import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {
    pitchToHz,
    rateToSpeed,
    resolveOpenAiSpeechEndpoint,
    volumeToVoicecraftVolume,
} from '../../src/providers/openai-gateway';

test('rateToSpeed：百分比转倍率', () => {
    assert.equal(rateToSpeed('+50%'), 1.5);
    assert.equal(rateToSpeed('-20%'), 0.8);
    assert.equal(rateToSpeed('+0%'), 1);
    assert.equal(rateToSpeed(undefined), 1);
});

test('pitchToHz：赫兹偏移转带符号整数', () => {
    assert.equal(pitchToHz('+10Hz'), '+10');
    assert.equal(pitchToHz('-5Hz'), '-5');
    assert.equal(pitchToHz('+0Hz'), '+0');
    assert.equal(pitchToHz(undefined), '0');
});

test('volumeToVoicecraftVolume：百分比转小数字符串', () => {
    assert.equal(volumeToVoicecraftVolume('+50%'), '0.5');
    assert.equal(volumeToVoicecraftVolume('-30%'), '-0.3');
    assert.equal(volumeToVoicecraftVolume('+0%'), '0');
    assert.equal(volumeToVoicecraftVolume(undefined), '0');
});

test('resolveOpenAiSpeechEndpoint：自动补全路径', () => {
    assert.equal(resolveOpenAiSpeechEndpoint('https://a.com'), 'https://a.com/v1/audio/speech');
    assert.equal(resolveOpenAiSpeechEndpoint('https://a.com/'), 'https://a.com/v1/audio/speech');
    assert.equal(
        resolveOpenAiSpeechEndpoint('https://a.com/v1/audio/speech'),
        'https://a.com/v1/audio/speech',
    );
});

test('resolveOpenAiSpeechEndpoint：尾斜杠不重复拼接（回归）', () => {
    assert.equal(
        resolveOpenAiSpeechEndpoint('https://a.com/v1/audio/speech/'),
        'https://a.com/v1/audio/speech',
    );
    assert.equal(
        resolveOpenAiSpeechEndpoint('  https://a.com//  '),
        'https://a.com/v1/audio/speech',
    );
});
