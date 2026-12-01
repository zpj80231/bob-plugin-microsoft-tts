/**
 * @module core/tts-timeout
 * @description 根据文本长度估算 TTS 请求的合理超时预算。
 *
 * TTS 的合成耗时主要取决于实际发音内容，而不是 UTF-16 字符串长度。
 * 这里按中日韩字符、拉丁字母和数字估算发音单位，再叠加固定的网络开销，
 * 让短文本更快失败、长文本获得更充足的等待时间。
 */

/** 最短请求预算（毫秒），覆盖 50 个有效发音单位以内 */
const MIN_TIMEOUT_MS = 8000;

/** 最长请求预算（毫秒） */
const MAX_TIMEOUT_MS = 55000;

/** 固定预算可覆盖的有效发音单位数 */
const MIN_BUDGET_UNITS = 50;

/** 超过固定预算后每增加一个有效发音单位追加的毫秒数 */
const EXTRA_MS_PER_UNIT = 180;

/** 拉丁字母和数字相对中日韩字符的权重 */
const LATIN_UNIT_WEIGHT = 0.25;

/**
 * 判断码点是否为中日韩文字或日韩音节
 *
 * @param code - Unicode 码点
 * @returns 是否按一个完整发音单位计算
 */
function isCjkCodePoint(code: number): boolean {
    return (code >= 0x1100 && code <= 0x11ff)
        || (code >= 0x2e80 && code <= 0x2eff)
        || (code >= 0x3040 && code <= 0x30ff)
        || (code >= 0x3130 && code <= 0x318f)
        || (code >= 0x3400 && code <= 0x4dbf)
        || (code >= 0x4e00 && code <= 0x9fff)
        || (code >= 0xac00 && code <= 0xd7af)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0xff66 && code <= 0xff9f);
}

/**
 * 判断码点是否为拉丁字母或数字
 *
 * @param code - Unicode 码点
 * @returns 是否按四分之一个发音单位计算
 */
function isLatinCodePoint(code: number): boolean {
    return (code >= 0x0030 && code <= 0x0039)
        || (code >= 0x0041 && code <= 0x005a)
        || (code >= 0x0061 && code <= 0x007a)
        || (code >= 0x00c0 && code <= 0x02af)
        || (code >= 0x1e00 && code <= 0x1eff);
}

/**
 * 估算文本的发音单位数
 *
 * @param text - 待合成文本
 * @returns 加权后的发音单位数，标点和空白不计入
 */
export function estimateSpeechUnits(text: string): number {
    let units = 0;
    for (const char of text) {
        const code = char.codePointAt(0);
        if (code == null) continue;
        if (isCjkCodePoint(code)) {
            units += 1;
        } else if (isLatinCodePoint(code)) {
            units += LATIN_UNIT_WEIGHT;
        }
    }
    return units;
}

/**
 * 解析 Azure SSML 的语速百分比为倍率
 * @description 供超时估算与 OpenAI 兼容网关的 speed 参数共用，
 *   避免两处各自解析产生不一致。
 *
 * @param rate - 语速字符串，如 `'+50%'`、`'-20%'`
 * @returns 语速倍率，无法解析时返回 `1`
 */
export function parseRateMultiplier(rate: string | undefined): number {
    if (typeof rate !== 'string') return 1;
    const match = rate.match(/^([+-])(\d{1,3})%$/);
    if (!match) return 1;
    const delta = parseInt(match[2], 10) / 100;
    return match[1] === '+' ? 1 + delta : Math.max(0.1, 1 - delta);
}

/**
 * 计算一次 TTS 请求的总超时预算
 * @description 50 个有效发音单位以内统一使用 8 秒；超过后按每个单位 180ms
 *   递增，最长 55 秒。语速越慢，折算后的有效发音单位越多。
 *
 * @param text - 待合成文本
 * @param rate - 语速字符串，默认为正常语速
 * @returns 介于 8 秒到 55 秒之间的超时预算（毫秒）
 */
export function computeTtsTimeoutMs(text: string, rate?: string): number {
    const units = estimateSpeechUnits(text);
    if (units <= 0) return MIN_TIMEOUT_MS;

    const speed = parseRateMultiplier(rate);
    const effectiveUnits = units / speed;
    if (effectiveUnits <= MIN_BUDGET_UNITS) return MIN_TIMEOUT_MS;

    const budgetMs = MIN_TIMEOUT_MS + (effectiveUnits - MIN_BUDGET_UNITS) * EXTRA_MS_PER_UNIT;
    return Math.round(Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, budgetMs)));
}
