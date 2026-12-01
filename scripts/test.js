/**
 * @file 测试运行脚本
 * @description 用 esbuild 将 `tests/**\/*.test.ts` 打包为单个 ESM 文件后交给
 *   `node --test` 执行。
 *
 * 为什么需要打包而不是直接 `node --test tests/`：
 * - 源码使用无扩展名导入（`./text-split`），Node 原生 TS 类型剥离要求显式扩展名；
 * - 源码包含构造器参数属性等 Node 类型剥离不支持的语法；
 * - 打包同时把 Bob 运行时全局（`$option` 等）隔离在测试侧。
 *
 * 打包产物写入 `node_modules/.cache/bob-plugin-tests/`，不污染仓库。
 */

import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const root = path.resolve(__dirname, '..');
const testsDir = path.join(root, 'tests');
const outDir = path.join(root, 'node_modules', '.cache', 'bob-plugin-tests');
const bundlePath = path.join(outDir, 'tests.mjs');

fs.rmSync(outDir, {recursive: true, force: true});
fs.mkdirSync(outDir, {recursive: true});

esbuild.buildSync({
    entryPoints: [path.join(testsDir, 'index.test.ts')],
    outfile: bundlePath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: ['node24'],
    // node:test / node:assert 由运行时提供，不打进产物。
    external: ['node:*'],
    logLevel: 'info',
    sourcemap: 'inline',
});

const result = spawnSync(process.execPath, ['--test', bundlePath], {stdio: 'inherit'});
process.exit(result.status ?? 1);
