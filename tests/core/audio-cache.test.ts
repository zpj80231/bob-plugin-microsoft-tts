import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {AudioCache} from '../../src/core/audio-cache';

const TTL = 60_000;

test('AudioCache：命中缓存不重复合成', async () => {
    const cache = new AudioCache(TTL, 1000, 1000, 10);
    let calls = 0;
    const synth = async () => {
        calls++;
        return [1, 2, 3];
    };
    const first = await cache.run('k', synth);
    const second = await cache.run('k', synth);
    assert.deepEqual(first, [1, 2, 3]);
    assert.deepEqual(second, [1, 2, 3]);
    assert.equal(calls, 1);
});

test('AudioCache：并发相同请求共享一次合成', async () => {
    const cache = new AudioCache(TTL, 1000, 1000, 10);
    let calls = 0;
    const synth = async () => {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return [9, 9];
    };
    const [a, b] = await Promise.all([cache.run('k', synth), cache.run('k', synth)]);
    assert.deepEqual(a, [9, 9]);
    assert.deepEqual(b, [9, 9]);
    assert.equal(calls, 1);
});

test('AudioCache：失败结果不缓存', async () => {
    const cache = new AudioCache(TTL, 1000, 1000, 10);
    let calls = 0;
    const failing = async () => {
        calls++;
        throw new Error('boom');
    };
    await assert.rejects(() => cache.run('k', failing));
    await assert.rejects(() => cache.run('k', failing));
    assert.equal(calls, 2);
});

test('AudioCache：超过单条上限的音频不入缓存', async () => {
    const cache = new AudioCache(TTL, 100, 10, 10);
    let calls = 0;
    const synth = async () => {
        calls++;
        return new Array(20).fill(0);
    };
    await cache.run('k', synth);
    await cache.run('k', synth);
    assert.equal(calls, 2);
});

test('AudioCache：按 LRU 淘汰最久未使用的条目', async () => {
    const cache = new AudioCache(TTL, 1000, 1000, 2);
    let calls = 0;
    const make = () => async () => {
        calls++;
        return [calls];
    };
    await cache.run('a', make());
    await cache.run('b', make());
    // 命中 a，使 b 成为最久未使用
    await cache.run('a', make());
    // 写入 c 触发淘汰，b 应被移除
    await cache.run('c', make());
    const before = calls;
    await cache.run('b', make());
    assert.equal(calls, before + 1, 'b 应已淘汰并重新合成');
});

test('AudioCache：返回普通数组，调用方可安全修改', async () => {
    const cache = new AudioCache(TTL, 1000, 1000, 10);
    const first = await cache.run('k', async () => [1, 2, 3]);
    first[0] = 99;
    const second = await cache.run('k', async () => [1, 2, 3]);
    assert.deepEqual(second, [1, 2, 3], '调用方修改不应污染缓存');
});
