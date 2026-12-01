import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {resolveProviderId} from '../../src/providers';

test('resolveProviderId：合法值原样返回', () => {
    assert.equal(resolveProviderId('edge-tts', ''), 'edge-tts');
    assert.equal(resolveProviderId('azure-cognitive', ''), 'azure-cognitive');
    assert.equal(resolveProviderId('azure-trial', ''), 'azure-trial');
});

test('resolveProviderId：缺失或非法值回退 edge-tts', () => {
    assert.equal(resolveProviderId(undefined, ''), 'edge-tts');
    assert.equal(resolveProviderId('', ''), 'edge-tts');
    assert.equal(resolveProviderId('nonsense', ''), 'edge-tts');
});

test('resolveProviderId：openai-gateway 需有效 HTTP(S) 端点', () => {
    assert.equal(
        resolveProviderId('openai-gateway', 'https://gw.example.com'),
        'openai-gateway',
    );
    assert.throws(() => resolveProviderId('openai-gateway', ''));
    assert.throws(() => resolveProviderId('openai-gateway', 'ftp://gw.example.com'));
    assert.throws(() => resolveProviderId('openai-gateway', 'httpx://gw.example.com'));
});
