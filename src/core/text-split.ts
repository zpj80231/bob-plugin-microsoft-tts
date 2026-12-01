/**
 * @module core/text-split
 * @description 长文本分块工具。
 *
 * 将超长文本按句子边界拆分为适合 TTS API 限制的块，
 * 避免单次请求超过服务端字符数上限。
 */

/**
 * 句子边界正则：中英文句末标点 + 换行符。
 *
 * 拉丁语系按 `. ! ? ;` 断句，中文按 `。！？；` 断句；
 * 保留原标点，避免分块后拼接时丢失句读。
 */
const SENTENCE_PATTERN = /[^。！？；\n.!?;]*[。！？；\n.!?;]|[^。！？；\n.!?;]+/g;

/**
 * 将文本按句子边界拆分为不超过 `maxChunkSize` 字符的块。
 *
 * 拆分规则：
 * - 以中英文句末标点、分号和换行符为句子边界，并保留原标点；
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
    const sentences = text.match(SENTENCE_PATTERN) || [];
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
