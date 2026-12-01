/**
 * @file Edge 大声朗读 Provider 主流程
 * @description 本文件实现了通过 Microsoft Edge 浏览器"大声朗读"功能的 WebSocket
 *   协议进行语音合成的 Provider。该方案无需 API Key，通过模拟 Edge 浏览器的
 *   WebSocket 连接获取合成音频。
 *
 * 核心流程：
 * 1. 校验 Bob 运行时是否支持 `$websocket` API（需 Bob 1.6.0+）；
 * 2. 解析输出格式（仅支持 MP3）；
 * 3. 建立 WebSocket 连接，发送语音配置和 SSML 请求；
 * 4. 接收二进制帧，提取音频数据；
 * 5. 收到 `turn.end` 信号后拼接所有音频块并返回。
 *
 * 重试策略：
 * 新端点 `api.msedgeservices.com` 会**间歇性**以 HTTP 429 拒绝 WebSocket 握手
 * （2026-10-28 实测成功率约 50%~85%，响应体为空且没有 `Retry-After`），
 * 因此快速失败按 500ms 起步的指数退避重试，见 {@link MAX_ATTEMPTS}；
 * 慢握手超时最多再试一次，避免短文本长时间等待。
 * 服务端明确拒绝的请求（如 `Unsupported voice`）不重试。
 */

import type {SynthesisRequest} from '../../types';
import {makeError} from '../../util/error';
import {delay} from '../../util/async';
import {buildSsml} from '../../core/ssml';
import {splitText} from '../../core/text-split';
import {
    buildSpeechConfig,
    buildWebSocketHeaders,
    buildWebSocketUrl,
    createConnectionId,
    makeSsmlMessage,
} from './protocol';
import {concatBytes} from '../../util/bytes';
import {extractAudioPayload} from './frame';
import {computeTtsTimeoutMs} from '../../core/tts-timeout';

/**
 * 默认音频输出格式
 * @description Edge 大声朗读 WebSocket 协议支持的 MP3 输出格式。
 */
const DEFAULT_OUTPUT_FORMAT = 'audio-24khz-96kbitrate-mono-mp3';

/**
 * Edge 协议支持的输出格式白名单
 * @description 实测仅 24kHz MP3 稳定可用；用户配置为 48kHz 等格式时回退到默认值。
 */
const SUPPORTED_OUTPUT_FORMATS = new Set([
    'audio-24khz-48kbitrate-mono-mp3',
    'audio-24khz-96kbitrate-mono-mp3',
    'audio-24khz-160kbitrate-mono-mp3',
]);

/**
 * 单块文本最大字符数
 * @description 超过此值的文本会按句子边界分块后逐块合成，再拼接音频。
 *   取 1500 与 Azure 认知服务保持一致，避免单次 WebSocket 请求过长。
 */
const MAX_CHUNK_SIZE = 1500;

/**
 * 最大分块数量，超过此值拒绝合成
 */
const MAX_CHUNKS = 40;

/**
 * 最大尝试次数（含首次）
 * @description 实测 429 极少连续出现 3 次以上，4 次尝试成功率已足够高；
 *   同时把最坏等待控制在"最多 4 次握手 + 约 3.5~5 秒退避"的量级。
 */
const MAX_ATTEMPTS = 4;

/**
 * 重试基础退避时长（毫秒）
 * @description 第 n 次重试等待 `RETRY_BASE_DELAY_MS × 2^(n-1)`，另叠加 0~500ms 抖动，
 *   避免同一时刻的多个请求同步重试再次撞上限流。
 */
const RETRY_BASE_DELAY_MS = 500;

/**
 * 重试抖动上限（毫秒）
 * @description 在指数退避基础上额外叠加 0~500ms 随机等待，降低并发请求同步重试的概率。
 */
const RETRY_JITTER_MS = 500;

/**
 * 快速失败判定阈值（毫秒）
 * @description 耗时超过该值的非握手超时失败不再重试，避免慢请求耗尽预算。
 */
const FAST_RETRY_MAX_MS = 5000;

/**
 * 重试前必须保留的最小尝试预算（毫秒）
 * @description 剩余预算不足时直接返回错误，避免等到宿主超时才给出结果。
 */
const MIN_RETRY_ATTEMPT_MS = 1000;

/**
 * 握手超时允许触发的最大重试次数
 * @description 握手迟迟不完成通常意味着网络或服务端异常，最多再试一次。
 */
const MAX_CONNECT_TIMEOUT_RETRIES = 1;

/** 动态握手超时的下限（毫秒） */
const MIN_CONNECT_TIMEOUT_MS = 4000;

/** 动态握手超时的上限（毫秒） */
const MAX_CONNECT_TIMEOUT_MS = 6000;

/** 限流判定：429 出现在状态码字段或错误文本中 */
const RATE_LIMIT_RE = /(?:^|\D)429(?:\D|$)/;

/**
 * 服务端明确拒绝的错误文案
 * @description 仅匹配具体的不可修复错误，避免把单独出现的 `invalid` 或 `ssml`
 *   误判为永久错误；5xx 与 429 会在分类时优先视为可重试。
 */
const PERMANENT_REJECTION_RE = new RegExp(
    'unsupported\\s+voice'
    + '|(?:invalid|unsupported)\\s+(?:request|ssml|voice)'
    + '|(?:request|ssml)\\s+(?:(?:is|was)\\s+)?invalid'
    + '|invalid\\s+synthesis\\s+request'
    + '|ssml\\s+(?:syntax|format|parse|parsing)\\s+error',
    'i',
);

/**
 * Bob 原生层透出的错误类型 → 中文提示
 * @description `$websocket` 的错误对象里 `type` 字段是底层 Starscream 的枚举名，
 *   对用户毫无意义，命中已知枚举时替换成可读说明；未知值保持原样便于排查。
 */
const ERROR_TYPE_HINTS: Record<string, string> = {
    notAnUpgrade: '服务端拒绝握手（HTTP 状态非 101，常见于限流 429 或封禁 403）',
    upgradeError: '握手升级失败',
    protocolError: 'WebSocket 协议错误',
    compressionError: 'WebSocket 压缩帧解析失败',
    connectionClosed: '连接被服务端关闭',
    timeout: '连接超时',
};

/**
 * 带重试元信息的 Edge TTS 错误。
 */
type EdgeError = Error & {
    /** `false` 表示该错误不可重试；`undefined` 视为可重试 */
    retryable?: boolean;
    /** 是否为服务端限流（HTTP 429） */
    rateLimited?: boolean;
    /** 是否为握手超时 */
    connectTimedOut?: boolean;
};

/** WebSocket 回调错误的归一化信息 */
interface SocketErrorInfo {
    /** 可直接展示和分类的错误文本 */
    detail: string;
    /** 错误对象携带的 HTTP 状态码 */
    statusCode?: number;
    /** WebSocket 关闭码 */
    closeCode?: number;
}

/** 单次 WebSocket 失败的分类结果 */
interface SocketFailureClassification {
    /** 是否允许重试 */
    retryable: boolean;
    /** 是否为服务端限流 */
    rateLimited: boolean;
}

/**
 * 解析音频输出格式
 * @description 仅接受 {@link SUPPORTED_OUTPUT_FORMATS} 白名单内的格式，
 *   其他格式或空值均回退到 {@link DEFAULT_OUTPUT_FORMAT}。
 *
 * @param format - 用户配置的输出格式字符串，如 `'audio-24khz-96kbitrate-mono-mp3'`
 * @returns 有效的 MP3 输出格式字符串
 */
function resolveOutputFormat(format: string | undefined): string {
    if (format && SUPPORTED_OUTPUT_FORMATS.has(format)) return format;
    return DEFAULT_OUTPUT_FORMAT;
}

/**
 * 截断过长文本
 *
 * @param text - 原始文本
 * @param max - 保留的最大长度
 * @returns 超出长度时补 `…` 的文本
 */
function truncate(text: string, max: number): string {
    return text.length > max ? text.slice(0, max) + '…' : text;
}

/**
 * 把 Bob `$websocket` 回调里拿到的错误转换成可读文案
 * @description Bob 在 `listenError` 中传入的可能是字符串、`Error`，也可能是
 *   由原生层桥接过来的**普通对象**（形如 `{"code":0,"type":"..."}`）。
 *   直接 `JSON.stringify` 会得到用户看不懂的 JSON，真实原因（如 429）也被淹没，
 *   因此优先挑出 message/reason/code 等字段拼成人类可读文本，仅在没有可用字段时
 *   才回退到 JSON。
 *
 * @param error - 回调收到的原始错误
 * @returns 可读的错误描述及可用于重试分类的结构化状态码
 */
function describeSocketError(error: unknown): SocketErrorInfo {
    if (typeof error === 'string') {
        return {detail: error};
    }
    if (error instanceof Error) {
        const record = error as Error & {statusCode?: unknown; code?: unknown};
        return {
            detail: error.message,
            statusCode: toHttpStatus(record.statusCode),
            closeCode: toCloseCode(record.code),
        };
    }
    if (error && typeof error === 'object') {
        const record = error as Record<string, unknown>;
        const parts: string[] = [];
        let statusCode: number | undefined;
        let closeCode: number | undefined;

        // 按“信息量”从高到低挑选字段
        const textKeys = ['message', 'reason', 'error', 'type', 'description'];
        const numberKeys = ['status', 'statusCode', 'code'];

        for (const key of textKeys) {
            const value = record[key];
            if (typeof value === 'string' && value) {
                parts.push(key === 'type' && ERROR_TYPE_HINTS[value] ? ERROR_TYPE_HINTS[value] : value);
            }
        }
        for (const key of numberKeys) {
            const value = record[key];
            if (typeof value === 'number' || (typeof value === 'string' && value)) {
                parts.push(key + '=' + value);
                if (key === 'code') {
                    closeCode = closeCode || toCloseCode(value);
                }
                statusCode = statusCode || toHttpStatus(value);
            }
        }

        if (parts.length > 0) {
            return {detail: parts.join(', '), statusCode, closeCode};
        }

        try {
            const json = JSON.stringify(error);
            if (json && json !== '{}') {
                return {detail: truncate(json, 200), statusCode, closeCode};
            }
        } catch (_) {
            // JSON.stringify 可能因循环引用抛错，落到下面的兜底
        }
        return {detail: Object.prototype.toString.call(error), statusCode, closeCode};
    }
    return {detail: String(error)};
}

/**
 * 把未知值转换为 HTTP 状态码
 *
 * @param value - 原始状态字段
 * @returns 400–599 范围内的整数，否则为 `undefined`
 */
function toHttpStatus(value: unknown): number | undefined {
    const code = toInteger(value);
    return code != null && code >= 400 && code <= 599 ? code : undefined;
}

/**
 * 把未知值转换为 WebSocket 关闭码
 *
 * @param value - 原始关闭码字段
 * @returns 1000–4999 范围内的整数，否则为 `undefined`
 */
function toCloseCode(value: unknown): number | undefined {
    const code = toInteger(value);
    return code != null && code >= 1000 && code <= 4999 ? code : undefined;
}

/**
 * 把数字或纯数字字符串转换为整数
 *
 * @param value - 原始值
 * @returns 整数，无法转换时为 `undefined`
 */
function toInteger(value: unknown): number | undefined {
    if (typeof value === 'number' && isFinite(value)) return Math.trunc(value);
    if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value);
    return undefined;
}

/**
 * 从错误文案中提取 HTTP 状态码
 *
 * @param detail - 原始错误描述
 * @returns 400–599 范围内的状态码，否则为 `undefined`
 */
function extractHttpStatus(detail: string): number | undefined {
    const match = detail.match(/(?:^|\D)([45]\d{2})(?:\D|$)/);
    if (!match) return undefined;
    return toHttpStatus(match[1]);
}

/**
 * 统一判断 WebSocket 失败是否可以重试
 * @description 429、5xx 和未知传输错误保持可重试；明确的请求内容错误不重试。
 *   5xx 与 429 优先于错误文案，避免服务端错误详情中偶然出现 `invalid` 或 `ssml`
 *   时被误判为永久失败。
 *
 * @param info - 归一化后的错误信息
 * @returns 重试与限流标记
 */
function classifySocketFailure(info: SocketErrorInfo): SocketFailureClassification {
    const httpStatus = info.statusCode || extractHttpStatus(info.detail);

    if (httpStatus === 429 || RATE_LIMIT_RE.test(info.detail)) {
        return {retryable: true, rateLimited: true};
    }
    if (httpStatus != null && httpStatus >= 500 && httpStatus <= 599) {
        return {retryable: true, rateLimited: false};
    }
    if (httpStatus != null && httpStatus >= 400 && httpStatus < 500
        && httpStatus !== 408 && httpStatus !== 409 && httpStatus !== 425) {
        return {retryable: false, rateLimited: false};
    }
    if (info.closeCode === 1008) {
        return {retryable: false, rateLimited: false};
    }
    if (PERMANENT_REJECTION_RE.test(info.detail)) {
        return {retryable: false, rateLimited: false};
    }
    return {retryable: true, rateLimited: false};
}

/**
 * 构造带重试元信息的错误
 *
 * @param message - 展示给用户的错误描述
 * @param detail - 附加调试信息（原始错误文本）
 * @param retryable - 是否允许重试
 * @param rateLimited - 是否为服务端限流
 * @returns 可被重试逻辑识别的错误对象
 */
function makeEdgeError(
    message: string,
    detail: string,
    retryable: boolean,
    rateLimited: boolean,
    connectTimedOut = false,
): EdgeError {
    const err = makeError('api', message, detail) as EdgeError;
    err.retryable = retryable;
    err.rateLimited = rateLimited;
    err.connectTimedOut = connectTimedOut;
    return err;
}

/**
 * 返回距离请求截止时间剩余的毫秒数
 *
 * @param deadline - 请求截止时间戳
 * @returns 剩余毫秒数，已过期时为 0
 */
function remainingMs(deadline: number): number {
    return Math.max(0, deadline - Date.now());
}

/**
 * 计算本次请求允许的握手超时
 *
 * @param budgetMs - 整次请求的总预算
 * @returns 4~6 秒之间的握手超时（毫秒）
 */
function computeConnectTimeoutMs(budgetMs: number): number {
    return Math.round(Math.max(MIN_CONNECT_TIMEOUT_MS, Math.min(MAX_CONNECT_TIMEOUT_MS, budgetMs * 0.45)));
}

/**
 * 构造请求总时限已耗尽的错误
 *
 * @param timeoutSec - 本次请求的实际预算（秒）
 * @returns 不可重试的超时错误
 */
function makeRequestTimeoutError(timeoutSec: number): EdgeError {
    return makeEdgeError(
        `Edge TTS 请求超时（${timeoutSec}s）`,
        'request timeout',
        false,
        false,
    );
}

/**
 * 归一化任意异常为 {@link EdgeError}
 *
 * @param raw - 捕获到的任意异常
 * @returns 带重试元信息的错误对象
 */
function toEdgeError(raw: unknown): EdgeError {
    if (raw && typeof raw === 'object' && 'retryable' in (raw as Record<string, unknown>)) {
        return raw as EdgeError;
    }
    const message = raw instanceof Error ? raw.message : String(raw);
    return makeEdgeError(message, message, true, false);
}

/**
 * 把重试过程中的中间失败转换成最终展示的错误
 *
 * @param err - 最后一次失败
 * @param attempts - 实际尝试次数
 * @returns 最终抛出的错误
 */
function finalizeFailure(err: EdgeError, attempts: number): EdgeError {
    if (attempts <= 1) return err;
    const message = err.rateLimited
        ? `Edge TTS 服务端限流（HTTP 429），已尝试 ${attempts} 次仍失败，请稍后再试`
        : `${err.message}（已尝试 ${attempts} 次）`;
    return makeEdgeError(message, err.message, false, !!err.rateLimited);
}

/**
 * 输出单次失败日志（仅在 Bob 调试环境可用）
 *
 * @param attempt - 第几次尝试
 * @param err - 失败原因
 * @param retrying - 是否还会继续重试
 */
function logAttemptFailure(attempt: number, err: EdgeError, retrying: boolean): void {
    if (typeof $log === 'undefined' || !$log || !$log.error) return;
    $log.error(`[edge-tts] 第 ${attempt} 次合成失败${retrying ? '，准备重试' : ''}：${err.message}`);
}

/**
 * 单次 WebSocket 合成尝试
 * @description 建立一次 WebSocket 连接完成合成，失败时抛出带 `retryable` 标记的
 *   {@link EdgeError}，由外层 {@link synthesizeViaEdgeTts} 决定是否重试。
 *
 * @param params - 语音合成请求参数
 * @param outputFormat - 已校验的音频输出格式
 * @param deadline - 整次 TTS 请求的统一截止时间戳
 * @param budgetMs - 整次 TTS 请求的总预算
 * @returns MP3 格式的音频字节数组
 */
function synthesizeOnce(
    params: SynthesisRequest,
    outputFormat: string,
    deadline: number,
    budgetMs: number,
): Promise<number[]> {
    return new Promise<number[]>((resolve, reject) => {
        if (remainingMs(deadline) <= 0) {
            reject(makeRequestTimeoutError(Math.max(1, Math.ceil(budgetMs / 1000))));
            return;
        }

        const timeoutSec = Math.max(1, Math.ceil(budgetMs / 1000));
        const requestId = createConnectionId();
        const connectionId = createConnectionId();
        const muid = createConnectionId();
        const chunks: number[][] = [];
        let finished = false;
        let socket: BobWebSocket | undefined;
        let connectTimer: ReturnType<typeof setTimeout> | undefined;
        let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

        function cleanup(): void {
            if (connectTimer != null) {
                clearTimeout(connectTimer);
                connectTimer = undefined;
            }
            if (deadlineTimer != null) {
                clearTimeout(deadlineTimer);
                deadlineTimer = undefined;
            }
            const activeSocket = socket;
            socket = undefined;
            if (activeSocket && typeof activeSocket.close === 'function') {
                try { activeSocket.close(); } catch (_) {}
            }
            chunks.length = 0;
        }

        function done(err: Error | null, bytes?: number[]): void {
            if (finished) return;
            finished = true;
            cleanup();
            if (err) {
                reject(err);
                return;
            }
            resolve(bytes!);
        }

        function fail(
            message: string,
            detail: string,
            retryable: boolean,
            rateLimited = false,
            connectTimedOut = false,
        ): void {
            done(makeEdgeError(message, detail, retryable, rateLimited, connectTimedOut));
        }

        try {
            deadlineTimer = setTimeout(() => {
                fail(
                    `Edge TTS 请求超时（${timeoutSec}s）`,
                    'request timeout',
                    false,
                );
            }, remainingMs(deadline));

            socket = $websocket!.new({
                url: buildWebSocketUrl(connectionId),
                timeoutInterval: timeoutSec,
                header: buildWebSocketHeaders(muid),
            });

            const connectBudgetMs = Math.max(
                1,
                Math.min(computeConnectTimeoutMs(budgetMs), remainingMs(deadline)),
            );
            connectTimer = setTimeout(() => {
                fail(
                    `Edge TTS 连接超时（${Math.ceil(connectBudgetMs / 1000)}s 内未建立连接）`,
                    'connect timeout',
                    true,
                    false,
                    true,
                );
            }, connectBudgetMs);

            socket.listenOpen(function () {
                if (finished) return;
                if (connectTimer != null) {
                    clearTimeout(connectTimer);
                    connectTimer = undefined;
                }
                socket!.sendString(buildSpeechConfig(requestId, outputFormat));
                socket!.sendString(makeSsmlMessage(requestId, buildSsml({ ...params, style: '' })));
            });

            socket.listenReceiveData(function (_, data) {
                if (finished) return;
                try {
                    const payload = extractAudioPayload(data);
                    if (payload.length > 0) {
                        chunks.push(payload);
                    }
                } catch (err) {
                    done(err as Error);
                }
            });

            socket.listenReceiveString(function (_, message) {
                if (finished) return;
                if (String(message).indexOf('Path:turn.end') >= 0) {
                    if (remainingMs(deadline) <= 0) {
                        fail(
                            `Edge TTS 请求超时（${timeoutSec}s）`,
                            'request timeout',
                            false,
                        );
                        return;
                    }
                    const bytes = concatBytes(chunks);
                    if (bytes.length === 0) {
                        fail('Edge TTS 没有返回音频数据', 'empty audio', true);
                        return;
                    }
                    done(null, bytes);
                }
            });

            socket.listenError(function (_, error) {
                if (finished) return;
                const info = describeSocketError(error);
                const {retryable, rateLimited} = classifySocketFailure(info);
                fail(
                    rateLimited
                        ? 'Edge TTS 服务端限流（HTTP 429）'
                        : `Edge TTS WebSocket 连接失败：${info.detail}`,
                    info.detail,
                    retryable,
                    rateLimited,
                );
            });

            // listenClose 在部分 Bob 版本不存在；存在时能拿到服务端关闭原因
            // （例如 "Unsupported voice xxx"），比一直等到超时快得多
            if (typeof socket.listenClose === 'function') {
                socket.listenClose(function (_socket: BobWebSocket, ...rest: unknown[]) {
                    if (finished) return;
                    const code = rest.filter((item): item is number => typeof item === 'number')[0];
                    const reason = rest.filter((item): item is string => typeof item === 'string').join(' ');
                    const detail = 'close ' + (code == null ? '' : code) + ' ' + reason;
                    const {retryable, rateLimited} = classifySocketFailure({
                        detail,
                        closeCode: code,
                    });
                    const label = code == null ? '连接被关闭' : '连接被关闭（code=' + code + '）';
                    fail(
                        `Edge TTS ${label}${reason ? '：' + reason : ''}`,
                        detail,
                        retryable,
                        rateLimited,
                    );
                });
            }

            socket.open();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            fail(`Edge TTS 合成失败：${msg}`, msg, false);
        }
    });
}

/**
 * 执行带重试的 Edge TTS 合成
 * @description 所有尝试共享按文本长度计算的截止时间。快速失败按 500ms 起步的
 *   指数退避重试，最多 {@link MAX_ATTEMPTS} 次；慢失败和握手超时最多再试一次。
 *
 * @param params - 语音合成请求参数
 * @param outputFormat - 已解析的音频输出格式
 * @returns MP3 格式的音频字节数组（`number[]`）
 * @throws 当重试后仍失败或请求超时时抛出错误
 */
async function synthesizeWithRetry(params: SynthesisRequest, outputFormat: string): Promise<number[]> {
    const budgetMs = computeTtsTimeoutMs(params.text, params.rate);
    const timeoutSec = Math.max(1, Math.ceil(budgetMs / 1000));
    const deadline = Date.now() + budgetMs;
    let attempts = 0;
    let connectTimeoutRetries = 0;
    let last: EdgeError | undefined;

    while (attempts < MAX_ATTEMPTS) {
        if (remainingMs(deadline) <= 0) {
            last = makeRequestTimeoutError(timeoutSec);
            break;
        }

        attempts++;
        const startedAt = Date.now();
        try {
            return await synthesizeOnce(params, outputFormat, deadline, budgetMs);
        } catch (raw) {
            const err = toEdgeError(raw);
            last = err;
            if (remainingMs(deadline) <= 0) {
                last = makeRequestTimeoutError(timeoutSec);
                logAttemptFailure(attempts, last, false);
                break;
            }
            const elapsed = Date.now() - startedAt;
            const waitMs = RETRY_BASE_DELAY_MS * Math.pow(2, attempts - 1)
                + Math.floor(Math.random() * RETRY_JITTER_MS);
            const slowFailure = elapsed >= FAST_RETRY_MAX_MS && !err.connectTimedOut;
            const connectRetryExhausted = !!err.connectTimedOut
                && connectTimeoutRetries >= MAX_CONNECT_TIMEOUT_RETRIES;
            const enoughBudget = waitMs + MIN_RETRY_ATTEMPT_MS <= remainingMs(deadline);
            const retrying = err.retryable !== false
                && attempts < MAX_ATTEMPTS
                && !slowFailure
                && !connectRetryExhausted
                && enoughBudget;
            logAttemptFailure(attempts, err, retrying);
            if (!retrying) break;

            if (err.connectTimedOut) {
                connectTimeoutRetries++;
            }
            await delay(waitMs);
            if (remainingMs(deadline) <= 0) {
                last = makeRequestTimeoutError(timeoutSec);
                break;
            }
        }
    }

    throw finalizeFailure(last!, attempts);
}

/**
 * 通过 Edge 大声朗读 WebSocket 协议进行语音合成
 * @description 使用 Bob 的 `$websocket` API 与 Microsoft Edge 大声朗读服务建立
 *   WebSocket 连接，发送 SSML 请求并接收合成音频数据。短文本单次请求；
 *   超过 {@link MAX_CHUNK_SIZE} 的文本按句子边界分块，逐块合成后拼接音频。
 *   成功音频会进入 Provider 路由层的通用内存缓存。
 *
 * @param params - 语音合成请求参数
 * @returns MP3 格式的音频字节数组（`number[]`）
 * @throws 当运行时不支持 `$websocket`、重试后仍连接失败、音频数据为空时抛出错误
 */
export async function synthesizeViaEdgeTts(params: SynthesisRequest): Promise<number[]> {
    if (typeof $websocket === 'undefined' || !$websocket || !$websocket.new) {
        throw makeError('api', 'Edge TTS 需要 Bob 1.6.0+ 的 $websocket API');
    }

    const cleanText = params.text.trim();
    if (!cleanText) {
        throw makeError('api', '文本内容为空');
    }

    const outputFormat = resolveOutputFormat(params.outputFormat);
    const singleParams = { ...params, text: cleanText };
    if (cleanText.length <= MAX_CHUNK_SIZE) {
        return synthesizeWithRetry(singleParams, outputFormat);
    }

    const chunks = splitText(cleanText, MAX_CHUNK_SIZE);
    if (chunks.length > MAX_CHUNKS) {
        throw makeError('api', `文本过长，分块数量(${chunks.length})超过限制(${MAX_CHUNKS})`);
    }

    // 逐块串行合成：Edge 端点为 WebSocket 长连接，串行可避免并发握手触发限流。
    const audioChunks: number[][] = [];
    for (const chunk of chunks) {
        audioChunks.push(await synthesizeWithRetry({ ...params, text: chunk }, outputFormat));
    }
    return concatBytes(audioChunks);
}
