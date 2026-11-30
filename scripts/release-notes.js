/**
 * @module scripts/release-notes
 * @description 从 CHANGELOG.md 读取版本发布说明，并转换为 appcast 可展示的文本。
 */

import fs from 'node:fs';

/** appcast 更新说明最大长度 */
const MAX_DESCRIPTION_LENGTH = 4000;

/**
 * 从 CHANGELOG 中提取指定版本的内容
 *
 * @param file - CHANGELOG 路径
 * @param heading - 版本标题，如 `v1.2.0`
 * @returns 该版本的小节内容
 */
export function extractChangelogSection(file, heading) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const bareVersion = heading.replace(/^v/, '');
    const startPattern = new RegExp(`^#{1,2}\\s+(v?${escapeRegExp(bareVersion)})(?:\\s|$|\\()`);
    const nextPattern = /^#{1,2}\s+/;
    const section = [];
    let capture = false;

    for (const line of lines) {
        if (!capture && startPattern.test(line)) {
            capture = true;
            continue;
        }
        if (capture && nextPattern.test(line)) break;
        if (capture) section.push(line);
    }

    const text = section.join('\n').trim();
    if (!text) {
        throw new Error(`CHANGELOG.md does not contain release notes for ${heading}`);
    }
    return text;
}

/**
 * 读取 CHANGELOG 中指定版本的发布说明
 *
 * @param changelogPath - CHANGELOG 路径
 * @param version - 不带 `v` 前缀的版本号
 * @returns Markdown 格式的发布说明
 */
export function loadReleaseNotes(changelogPath, version) {
    return extractChangelogSection(changelogPath, `v${version}`);
}

/**
 * 将 Markdown 发布说明转换为适合 appcast 展示的文本
 *
 * @param markdown - Markdown 内容
 * @returns 保留“【新功能】”等标题、去除链接和强调标记后的文本
 */
export function markdownToAppcastText(markdown) {
    const text = markdown
        .replace(/^#{1,6}\s+v?\d+\.\d+\.\d+(?:\s+\([^)]*\))?\s*$/gm, '')
        .replace(/^#{1,6}\s+(.+)$/gm, '【$1】')
        .replace(/^\s*[-*]\s+/gm, '• ')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/^\s*---+\s*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return text.slice(0, MAX_DESCRIPTION_LENGTH).trim();
}

/**
 * 生成 appcast 的更新说明
 *
 * @param markdown - Markdown 发布说明
 * @returns 客户端可展示的纯文本
 */
export function buildAppcastDescription(markdown) {
    const text = markdownToAppcastText(markdown);
    return text || '本次更新包含若干修复与优化。';
}

/**
 * 转义正则特殊字符
 *
 * @param value - 原始字符串
 * @returns 可用于正则的字符串
 */
function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
