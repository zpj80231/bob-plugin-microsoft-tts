import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {buildSsml, escapeXml} from '../../src/core/ssml';
import type {SynthesisRequest} from '../../src/types';

function makeRequest(overrides: Partial<SynthesisRequest> = {}): SynthesisRequest {
    return {
        providerId: 'azure-cognitive',
        text: '你好世界',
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

test('escapeXml：转义全部 XML 特殊字符', () => {
    assert.equal(escapeXml(`<&>"'`), '&lt;&amp;&gt;&quot;&apos;');
});

test('buildSsml：正文与属性均被转义', () => {
    const ssml = buildSsml(makeRequest({
        text: 'a<b>c&d',
        voice: 'v"1',
        style: 'cheerful',
        rate: '+10%',
    }));
    assert.match(ssml, /a&lt;b&gt;c&amp;d/);
    assert.match(ssml, /name="v&quot;1"/);
    assert.match(ssml, /style="cheerful"/);
    assert.match(ssml, /rate="\+10%"/);
    assert.match(ssml, /<mstts:express-as/);
});

test('buildSsml：无 style 时不输出 express-as', () => {
    const ssml = buildSsml(makeRequest({style: ''}));
    assert.doesNotMatch(ssml, /express-as/);
    assert.match(ssml, /<prosody/);
});

test('buildSsml：恶意 style 值被转义，无法闭合属性', () => {
    const ssml = buildSsml(makeRequest({style: 'x"><script>'}));
    assert.doesNotMatch(ssml, /<script>/);
    assert.match(ssml, /&quot;&gt;&lt;script&gt;/);
});

test('buildSsml：空 rate/pitch/volume 回退默认值', () => {
    const ssml = buildSsml(makeRequest({rate: '', pitch: '', volume: ''}));
    assert.match(ssml, /rate="\+0%"/);
    assert.match(ssml, /pitch="\+0Hz"/);
    assert.match(ssml, /volume="\+0%"/);
});
