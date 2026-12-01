/**
 * @file 测试聚合入口
 * @description 汇总所有测试文件，供 `scripts/test.js` 作为唯一 esbuild 入口。
 *   新增测试文件时在此追加 import 即可。
 */

import './core/text-split.test';
import './core/audio-cache.test';
import './core/ssml.test';
import './core/tts-timeout.test';
import './providers/openai-gateway.test';
import './providers/index.test';
