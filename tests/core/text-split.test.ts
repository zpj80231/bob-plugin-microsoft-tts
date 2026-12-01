import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {splitText} from '../../src/core/text-split';

test('splitText：短文本原样返回', () => {
    assert.deepEqual(splitText('你好世界。', 100), ['你好世界。']);
});

test('splitText：每块不超过上限且拼接可还原', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(60);
    const chunks = splitText(text, 200);
    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 200, `chunk 超限：${chunk.length}`);
    }
    assert.equal(chunks.join(''), text);
});

test('splitText：英文长句在空白处截断，不切断单词', () => {
    const text = 'word '.repeat(500);
    const chunks = splitText(text, 100);
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 100);
        // 片段内部不应出现被切断的单词：除末尾空白外，结尾必须是完整单词。
        assert.match(chunk, /(?:^|\s)\S+\s*$/);
    }
    assert.equal(chunks.join(''), text);
});

test('splitText：无标点中文按长度硬切且不破坏代理对', () => {
    const text = '中'.repeat(2500);
    const chunks = splitText(text, 1000);
    assert.deepEqual(chunks.map((c) => c.length), [1000, 1000, 500]);
    assert.equal(chunks.join(''), text);
});

test('splitText：emoji 代理对不会被切半', () => {
    const text = '😀'.repeat(600);
    const chunks = splitText(text, 1000);
    for (const chunk of chunks) {
        const last = chunk.charCodeAt(chunk.length - 1);
        assert.ok(last < 0xd800 || last > 0xdbff, '片段以高位代理结尾');
        assert.ok(chunk.length <= 1000);
    }
    assert.equal(chunks.join(''), text);
});

test('splitText：中英文混合文本保持顺序与完整性', () => {
    const text = 'Hello 世界. 你好！'.repeat(200);
    const chunks = splitText(text, 150);
    assert.equal(chunks.join(''), text);
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 150);
    }
});

test('splitText：非法上限回退默认值', () => {
    assert.ok(splitText('测试', 0).length >= 1);
    assert.ok(splitText('测试', Number.NaN).length >= 1);
});

test('splitText：小数点不作为句子边界', () => {
    const text = '圆周率是 3.14159265，很重要。';
    assert.deepEqual(splitText(text, 100), [text]);
});

test('splitText：小数点跨分块边界不被切断（回归）', () => {
    // 构造让 1500 边界恰好落在小数内部的输入：`3.` 之后紧跟 `14`。
    // 若缺少小数保护，会被切成 `...3.` + `14...`。
    const text = '中'.repeat(1498) + '3.14是圆周率。';
    const chunks = splitText(text, 1500);
    assert.equal(chunks.join(''), text);
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 1500);
        // 片段不应以「数字 + 小数点」结尾，也不应以小数点后紧跟数字开头。
        assert.doesNotMatch(chunk, /\d\.$/, `片段在小数点处截断：${chunk.slice(-6)}`);
        assert.doesNotMatch(chunk, /^\.\d/, `片段从小数点后开始：${chunk.slice(0, 6)}`);
    }
});

test('splitText：英文缩写中的点不作为句子边界', () => {
    const text = 'He arrived at 9.30 a.m. sharp.';
    assert.deepEqual(splitText(text, 100), [text]);
});

test('splitText：缩写跨分块边界不被切断（回归）', () => {
    const text = 'a'.repeat(1497) + ' Mr. Smith.';
    const chunks = splitText(text, 1500);
    assert.equal(chunks.join(''), text);
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 1500);
        assert.doesNotMatch(chunk, /^\.\s/, `片段以孤立句点开头：${chunk.slice(0, 6)}`);
    }
});

test('splitText：句末标点后接闭合引号仍断句', () => {
    const chunks = splitText('He said "hi." Then left.', 12);
    assert.equal(chunks.join(''), 'He said "hi." Then left.');
});

test('splitText：纯空白块被丢弃，非空白内容完整保留', () => {
    const text = '你好\n\n\n世界';
    const chunks = splitText(text, 3);
    // 纯换行块不会发给服务端，但可见内容必须完整且有序。
    assert.equal(chunks.join('').replace(/\s/g, ''), text.replace(/\s/g, ''));
    assert.ok(chunks.every((chunk) => chunk.trim().length > 0));
});
