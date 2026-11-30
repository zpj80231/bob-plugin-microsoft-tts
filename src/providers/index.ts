/**
 * @file Provider 路由中心
 * @description TTS Provider 的注册、解析和调度。
 */

import type { ProviderId, SynthesisProvider, SynthesisRequest } from '../types';
import { VALID_PROVIDER_IDS } from '../types';
import { makeError } from '../util/error';
import { normalizeBytes } from '../util/bytes';
import { looksLikeAudioBytes } from '../core/audio';
import { AudioCache } from '../core/audio-cache';
import { synthesizeViaAzureCognitive } from './azure-cognitive';
import { synthesizeViaAzureTrial } from './azure-trial';
import { synthesizeViaEdgeTts } from './edge-tts';
import { resolveOpenAiSpeechEndpoint, synthesizeViaOpenAiGateway } from './openai-gateway';

/** Provider 映射表类型，用于测试注入自定义实现 */
export type ProviderMap = Partial<Record<ProviderId, SynthesisProvider>>;

/** 默认 Provider 注册表 */
const defaultProviders: Record<ProviderId, SynthesisProvider> = {
    'azure-cognitive': synthesizeViaAzureCognitive,
    'edge-tts': synthesizeViaEdgeTts,
    'azure-trial': synthesizeViaAzureTrial,
    'openai-gateway': synthesizeViaOpenAiGateway,
};

/** Provider 覆盖映射，供测试注入自定义实现 */
let _providerOverrides: ProviderMap = {};

/** 成功音频缓存时长（毫秒） */
const AUDIO_CACHE_TTL_MS = 5 * 60 * 1000;

/** 成功音频缓存总字节上限 */
const AUDIO_CACHE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;

/** 单条音频进入缓存的最大字节数 */
const AUDIO_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024;

/** 最多保留的缓存条目数 */
const AUDIO_CACHE_MAX_ENTRIES = 10;

/** 所有 Provider 共用的音频缓存 */
const audioCache = new AudioCache(
    AUDIO_CACHE_TTL_MS,
    AUDIO_CACHE_MAX_TOTAL_BYTES,
    AUDIO_CACHE_MAX_ENTRY_BYTES,
    AUDIO_CACHE_MAX_ENTRIES,
);

/**
 * 构造音频缓存 key
 * @description 只纳入实际影响合成结果的参数；自定义端点仅对 OpenAI 兼容网关生效。
 *
 * @param request - 已解析 Provider 的合成请求
 * @param providerId - 最终使用的 Provider
 * @returns 稳定的缓存 key
 */
function buildCacheKey(request: SynthesisRequest, providerId: ProviderId): string {
    return JSON.stringify([
        providerId,
        providerId === 'openai-gateway' ? resolveOpenAiSpeechEndpoint(request.customEndpoint) : '',
        request.text,
        request.locale,
        request.voice,
        request.rate,
        request.pitch,
        request.volume,
        request.style,
        request.outputFormat,
    ]);
}

/**
 * 设置 Provider 覆盖映射
 * @description 供测试注入自定义 Provider 实现，覆盖默认注册表中的 Provider。
 */
export function setProviderOverrides(overrides: ProviderMap): void {
    _providerOverrides = overrides;
}

/**
 * 解析最终使用的 Provider ID
 * @description 若 `providerId` 为空或未知则回退到 `'azure-cognitive'`；
 *   若明确选择 `'openai-gateway'` 但未配置有效端点，则抛出配置错误，
 *   避免静默切换到其他后端。
 *
 * @throws 当选择 OpenAI 兼容网关但端点为空或不是 HTTP(S) URL 时抛出错误
 */
export function resolveProviderId(providerId: string | undefined, customEndpoint: string | undefined): ProviderId {
    if (!providerId || !VALID_PROVIDER_IDS.has(providerId as ProviderId)) {
        return 'azure-cognitive';
    }
    if (providerId === 'openai-gateway') {
        if (!customEndpoint || !/^https?:\/\//i.test(customEndpoint.trim())) {
            throw makeError('api', '已选择 OpenAI 兼容网关，但网关地址为空或不是 HTTP(S) URL');
        }
        return 'openai-gateway';
    }
    return providerId as ProviderId;
}

/**
 * 通过 Provider 执行语音合成
 * @description 解析目标 Provider，调用其合成函数获取音频数据并校验。
 * @throws 当 Provider 未找到、音频数据为空或格式不合法时抛出错误
 */
export async function synthesizeWithProvider(
    request: SynthesisRequest,
): Promise<number[]> {
    const providerId = resolveProviderId(request.providerId, request.customEndpoint);
    const provider = _providerOverrides[providerId] || defaultProviders[providerId];
    if (!provider) {
        throw makeError('api', `未找到 TTS Provider：${providerId}`);
    }

    const resolvedRequest: SynthesisRequest = { ...request, providerId };
    return audioCache.run(
        buildCacheKey(resolvedRequest, providerId),
        async () => {
            const bytes = await normalizeBytes(await provider(resolvedRequest));
            if (bytes.length === 0) {
                throw makeError('api', '后端返回的音频数据为空');
            }
            if (providerId === 'openai-gateway' && !looksLikeAudioBytes(bytes)) {
                throw makeError('api', '自建网关没有返回可播放音频，请确认填写的是 /v1/audio/speech 完整 URL');
            }
            return bytes;
        },
    );
}
