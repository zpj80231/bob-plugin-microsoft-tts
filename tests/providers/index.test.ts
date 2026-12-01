import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {resolveProviderId, synthesizeWithProvider} from '../../src/providers';
import type {SynthesisRequest} from '../../src/types';

function makeRequest(overrides: Partial<SynthesisRequest> = {}): SynthesisRequest {
    return {
        providerId: 'azure-trial',
        text: '你好',
        locale: 'zh-CN',
        voice: 'zh-CN-XiaoxiaoNeural',
        rate: '+0%',
        pitch: '+0Hz',
        volume: '+0%',
        style: 'general',
        outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
        customEndpoint: '',
        ...overrides,
    };
}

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

test('synthesizeWithProvider：空文本统一拦截，不发起请求', async () => {
    // 用全局 fetch 守卫：若空文本校验失效，会真的发出网络请求并在此立即失败，
    // 而不是静默访问外网或挂起。
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = (() => {
        fetchCalls++;
        throw new Error('空文本不应触达网络');
    }) as typeof fetch;

    try {
        for (const text of ['', '   ', '\n\t']) {
            await assert.rejects(
                () => synthesizeWithProvider(makeRequest({text})),
                /文本内容为空/,
            );
        }
        assert.equal(fetchCalls, 0, '空文本校验失效：触发了网络请求');
    } finally {
        globalThis.fetch = originalFetch;
    }
});
