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
