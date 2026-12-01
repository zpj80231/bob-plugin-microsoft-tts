/**
 * @module core/text-split
 * @description 长文本分块工具。
 *
 * 将超长文本按句子边界拆分为适合 TTS API 限制的块，
 * 避免单次请求超过服务端字符数上限。
 */

/**
 * 硬句末标点：出现即断句，无需额外判断。
 *
 * 中文句号/感叹号/问号/分号、换行符，以及拉丁语系的 `! ? ;`。
 * 拉丁句号 `.` 不在此列——它可能是小数点或缩写的一部分，需单独判断。
 */
const HARD_TERMINATORS = new Set(['。', '！', '？', '；', '\n', '!', '?', ';']);

/** 句末标点后常见的闭合符号 */
const CLOSERS = new Set(['"', "'", ')', ']', '”', '’', '」', '』', '】']);

/**
 * 判断给定位置是否为句子结束
 *
 * @param text - 原始文本
 * @param index - 待判断字符的下标
 * @returns 该字符是否构成句末
 */
function isSentenceEnd(text: string, index: number): boolean {
    const char = text[index];
    if (HARD_TERMINATORS.has(char)) return true;
    if (char !== '.') return false;

    const next = index + 1 < text.length ? text[index + 1] : '';
    // 小数点（`3.14`）或缩写内部的点（`a.m.`、`e.g.`）后面紧跟字母/数字，
    // 不作为句末；只有后接空白、闭合符号或文本结尾时才断句。
    return next === '' || /\s/.test(next) || CLOSERS.has(next);
}

/**
 * 按句子边界切分文本
 * @description 与正则相比，逐字符扫描可以正确区分小数点/缩写中的 `.`，
 *   避免把 `3.14` 或 `a.m.` 从中间切开。
 *
 * @param text - 原始文本
 * @returns 句子数组，保留原标点
 */
function splitSentences(text: string): string[] {
    const sentences: string[] = [];
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        if (isSentenceEnd(text, i)) {
            sentences.push(text.slice(start, i + 1));
            start = i + 1;
        }
    }
    if (start < text.length) {
        sentences.push(text.slice(start));
    }
    return sentences;
}

/**
 * 将文本按句子边界拆分为不超过 `maxChunkSize` 字符的块。
 *
 * 拆分规则：
 * - 以中英文句末标点、分号和换行符为句子边界，并保留原标点；
 * - 小数点与缩写内部的 `.` 不作为句子边界；
 * - 单句超过 `maxChunkSize` 时优先在空白处截断，避免把英文单词切成两半；
 * - 相邻短句合并直到接近上限。
 *
 * @param text - 待拆分的文本
 * @param maxChunkSize - 每块最大字符数，默认 1500
 * @returns 文本块数组，每块长度 ≤ maxChunkSize
 */
export function splitText(text: string, maxChunkSize: number = 1500): string[] {
    let limit = Math.floor(maxChunkSize);
    if (!isFinite(limit) || limit < 1) {
        limit = 1500;
    }

    const chunks: string[] = [];
    const sentences = splitSentences(text);
    let currentChunk = '';

    for (let i = 0; i < sentences.length; i++) {
        const sentence = sentences[i];
        if (!sentence) continue;

        const pieces = sentence.length > limit
            ? splitLongSegment(sentence, limit)
            : [sentence];

        for (let j = 0; j < pieces.length; j++) {
            const piece = pieces[j];
            if (currentChunk && currentChunk.length + piece.length > limit) {
                chunks.push(currentChunk);
                currentChunk = '';
            }

            if (piece.length >= limit) {
                chunks.push(piece);
                currentChunk = '';
            } else {
                currentChunk += piece;
            }
        }
    }

    if (currentChunk) {
        chunks.push(currentChunk);
    }

    return chunks.filter((chunk) => chunk.trim().length > 0);
}

/**
 * 拆分超长句子
 * @description 优先在空白处截断，避免把英文单词切成两半；找不到合适空白时
 *   回退到按 Unicode 码点安全截断。空白保留在片段末尾，拼接后不丢分隔。
 *
 * @param segment - 待拆分的句子
 * @param limit - 每段最大 UTF-16 长度
 * @returns 拆分后的文本片段
 */
function splitLongSegment(segment: string, limit: number): string[] {
    const pieces: string[] = [];
    let rest = segment;

    while (rest.length > limit) {
        // 在 limit 之前的最后一段空白处断开（空白归入前一片段）。
        // 从 limit-1 开始找，保证片段长度不超过 limit。
        let cut = -1;
        for (let i = limit - 1; i > 0; i--) {
            if (/\s/.test(rest[i])) {
                cut = i + 1;
                break;
            }
        }
        if (cut <= 0) {
            cut = safeCodePointCut(rest, limit);
            cut = avoidDecimalSplit(rest, cut);
        }
        pieces.push(rest.slice(0, cut));
        rest = rest.slice(cut);
    }

    if (rest) {
        pieces.push(rest);
    }
    return pieces;
}

/**
 * 避免从数字中间截断
 * @description 无空白可断时的兜底保护：若截断点落在 `3.14` 这类数字 token 内部
 *   （两侧都是数字或小数点），向前回退到该 token 的起点，让整个数字留在下一片段。
 *
 * @param text - 原始文本
 * @param cut - 候选截断位置
 * @returns 调整后的截断位置
 */
function avoidDecimalSplit(text: string, cut: number): number {
    if (cut <= 1 || cut >= text.length) return cut;
    const prev = text[cut - 1];
    const next = text[cut];
    // 仅当截断点两侧都在数字 token 内（数字或小数点）时才需要回退。
    if (!/[\d.]/.test(prev) || !/[\d.]/.test(next)) {
        return cut;
    }
    let start = cut;
    while (start > 0 && /[\d.]/.test(text[start - 1])) {
        start--;
    }
    // 回退过度（start 为 0）时保持原位置，避免产生空片段。
    return start > 0 ? start : cut;
}

/**
 * 按 Unicode 码点安全截断
 * @description 避免把代理对（surrogate pair）切成两半：若截断点正好落在
 *   高位代理之后，则回退一位，让整个代理对留在下一个片段。
 *
 * @param text - 原始文本
 * @param limit - 最大 UTF-16 长度
 * @returns 不超过 limit 且不破坏代理对的截断位置
 */
function safeCodePointCut(text: string, limit: number): number {
    const code = text.charCodeAt(limit - 1);
    // 截断点前一位是高位代理时，回退一位避免把代理对切开。
    if (code >= 0xd800 && code <= 0xdbff && limit > 1) {
        return limit - 1;
    }
    return limit;
}
