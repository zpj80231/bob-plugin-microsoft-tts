import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {computeTtsTimeoutMs, estimateSpeechUnits, parseRateMultiplier} from '../../src/core/tts-timeout';

test('estimateSpeechUnits：CJK 按 1、拉丁按 0.25 计权', () => {
    assert.equal(estimateSpeechUnits('你好'), 2);
    assert.equal(estimateSpeechUnits('ab'), 0.5);
    assert.equal(estimateSpeechUnits('你好ab'), 2.5);
    assert.equal(estimateSpeechUnits('，。！'), 0);
});

test('parseRateMultiplier：解析语速百分比', () => {
    assert.equal(parseRateMultiplier('+50%'), 1.5);
    assert.equal(parseRateMultiplier('-20%'), 0.8);
    assert.equal(parseRateMultiplier('+0%'), 1);
    assert.equal(parseRateMultiplier(undefined), 1);
    assert.equal(parseRateMultiplier('invalid'), 1);
    // 下限保护：不低于 0.1
    assert.equal(parseRateMultiplier('-100%'), 0.1);
});

test('computeTtsTimeoutMs：短文本取下限 8 秒', () => {
    assert.equal(computeTtsTimeoutMs('你好'), 8000);
    assert.equal(computeTtsTimeoutMs(''), 8000);
});

test('computeTtsTimeoutMs：长文本按单位递增且不超上限', () => {
    const short = computeTtsTimeoutMs('中'.repeat(100));
    const long = computeTtsTimeoutMs('中'.repeat(2000));
    assert.ok(long > short);
    assert.ok(long <= 55000);
    assert.equal(computeTtsTimeoutMs('中'.repeat(100000)), 55000);
});

test('computeTtsTimeoutMs：语速越慢预算越大', () => {
    // 选 100 字，确保两种语速都未触及 55s 上限，才能体现差异。
    const text = '中'.repeat(100);
    const slow = computeTtsTimeoutMs(text, '-50%');
    const fast = computeTtsTimeoutMs(text, '+50%');
    assert.ok(slow > fast, `slow=${slow} fast=${fast}`);
});
