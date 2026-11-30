/**
 * @module core/text-split
 * @description 长文本分块工具。
 *
 * 将超长文本按句子边界拆分为适合 TTS API 限制的块，
 * 避免单次请求超过服务端字符数上限。
 */

/**
 * 将文本按句子边界拆分为不超过 `maxChunkSize` 字符的块。
 *
 * 拆分规则：
 * - 以中文句号、感叹号、问号、换行符为句子边界，并保留原标点；
 * - 单句超过 `maxChunkSize` 时按 Unicode 码点安全截断；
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
    const sentences = text.match(/[^。！？\n]*[。！？\n]|[^。！？\n]+/g) || [];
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
 * 按 Unicode 码点安全拆分超长句子
 *
 * @param segment - 待拆分的句子
 * @param limit - 每段最大 UTF-16 长度
 * @returns 拆分后的文本片段
 */
function splitLongSegment(segment: string, limit: number): string[] {
    const pieces: string[] = [];
    let current = '';

    for (const char of segment) {
        if (current && current.length + char.length > limit) {
            pieces.push(current);
            current = '';
        }
        current += char;
    }

    if (current) {
        pieces.push(current);
    }
    return pieces;
}
