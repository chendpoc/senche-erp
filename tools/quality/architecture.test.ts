import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ESLint } from 'eslint';
import config from './eslint.config.ts';
import { inspectArchitecture } from './architecture.ts';

function check(sources: Record<string, string>) {
  const files = new Set(Object.keys(sources));
  return inspectArchitecture(files, [...files].filter(file => !file.endsWith('.json')), file => sources[file]);
}

test('page transports are restricted to adapters, including aliases and computed properties', () => {
  const issues = check({
    'apps/web/src/pages/list.ts': 'fetch(url); const send = window["fetch"]; const { fetch: raw } = globalThis;',
    'apps/miniprogram/pages/a/index.ts': 'wx.request(opts); wx.cloud["callFunction"](opts);',
    'apps/web/src/pages/http.ts': "import { fetch as makeRequest } from 'undici'; import send from 'node-fetch';",
    'apps/web/src/request/transport.ts': 'fetch(url);',
    'apps/miniprogram/request/cloud.ts': 'wx.cloud.callFunction(opts);',
  });
  assert.equal(issues.length, 7);
  assert.ok(issues.every(line => line.startsWith('page transport: ')));
});

test('imports, re-exports and requires enforce depth; ordinary path text stays data', () => {
  assert.deepEqual(check({ 'scripts/a.ts': [
    "import type { X } from '../../../a.ts';", "export * from '../../../b.ts';",
    "const value = require('../../../c.ts');", "const example = '../../../data';",
  ].join('\n') }), ['a', 'b', 'c'].map(name => 'deep import: scripts/a.ts -> ../../../' + name + '.ts'));
});

test('file cycles resolve extensions and package exports, package cycles include separate files', () => {
  const sources = {
    'packages/a/package.json': '{"name":"@senche/a","exports":"./src/index.ts"}',
    'packages/b/package.json': '{"name":"@senche/b","exports":{".":"./src/index.ts"}}',
    'packages/a/src/index.ts': "export * from '@senche/b';",
    'packages/b/src/index.ts': "import './other.js';",
    'packages/b/src/other.ts': "import '@senche/a';",
  };
  const issues = check(sources);
  assert.ok(issues.includes('module cycle: packages/a/src/index.ts, packages/b/src/index.ts, packages/b/src/other.ts'));
  assert.ok(issues.includes('workspace cycle: @senche/a, @senche/b'));
  sources['packages/b/src/index.ts'] = '';
  assert.deepEqual(check(sources), ['workspace cycle: @senche/a, @senche/b']);
});

test('unused imports and unused locals are errors in the active ESLint config', async () => {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: config });
  const [result] = await eslint.lintText("import { unused } from './module'; export function run() { const stale = 1; }",
    { filePath: 'src/example.ts' });
  assert.equal(result.messages.filter(message => message.ruleId === '@typescript-eslint/no-unused-vars' && message.severity === 2).length, 2);
});

test('third-party date, decimal and collection primitives stay inside the shared utils package', async () => {
  const eslint = new ESLint({ overrideConfigFile: true, overrideConfig: config });
  for (const source of [
    "import Big from 'big.js';",
    "import utc from 'dayjs/plugin/utc.js';",
    "import { debounce } from 'es-toolkit';",
  ]) {
    const [result] = await eslint.lintText(source, { filePath: 'apps/web/src/example.ts' });
    assert.equal(result.messages.some(message => message.ruleId === 'no-restricted-imports' && message.severity === 2), true);
  }
  const [allowed] = await eslint.lintText("import Big from 'big.js'; export const zero = new Big(0);", {
    filePath: 'packages/utils/src/decimal.ts',
  });
  assert.equal(allowed.messages.some(message => message.ruleId === 'no-restricted-imports'), false);
});

test('workspace aliases resolve to the owning public entry and enforce shared dependency order', () => {
  const issues = check({
    'packages/constants/package.json': '{"name":"@senche/constants","dependencies":{"@senche/service":"workspace:local-service@*"}}',
    'apps/service/package.json': '{"name":"local-service","exports":{"./action":"./src/execute.ts"}}',
    'packages/constants/src/status.ts': "export * from '@senche/service/action';",
    'apps/service/src/execute.ts': "import '../../../packages/constants/src/status.ts';",
  });
  assert.ok(issues.includes('dependency direction: @senche/constants -> local-service'));
  assert.ok(issues.includes('module cycle: apps/service/src/execute.ts, packages/constants/src/status.ts'));
  assert.ok(issues.includes('workspace cycle: @senche/constants, local-service'));
});
