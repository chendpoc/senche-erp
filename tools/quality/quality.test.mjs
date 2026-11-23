import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sources } from './scope.mjs';
import { checkTemplate } from './wxml.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');

test('WXML checks real templates and preserves support for WeChat-specific bindings', async () => {
  for (const file of ['pages/samples/index.wxml', 'components/sample-card/index.wxml']) {
    assert.doesNotMatch((await checkTemplate(read(file), file)).join('\n'), /无法解析/);
  }

  // The built-in popup has a default slot and is used by the sample library.
  assert.match(read('miniprogram_npm/tdesign-miniprogram/popup/popup.wxml'), /<slot\b/);
  const fixture = `<template name="row">
  <view
    wx:if="{{ready}}"
    wx:for="{{entries}}"
    bind:tap="openEntry"
  >{{item.name}} <slot name="badge" /></view>
</template>
<template
  is="row"
  data="{{...listData}}"
/>\n`;
  assert.deepEqual(await checkTemplate(fixture, 'fixture.wxml'), []);
  const compressed = fixture.replace('\n    wx:for=', ' wx:for=');
  assert.match((await checkTemplate(compressed, 'fixture.wxml')).join('\n'), /逐属性换行/);
  assert.match((await checkTemplate(fixture.replace('  <view', '\t<view'), 'fixture.wxml')).join('\n'), /两空格缩进/);
  assert.match((await checkTemplate('<view>{{a+}}</view>', 'fixture.wxml')).join('\n'), /无法解析/);
  assert.match((await checkTemplate('<!-- prettier-ignore -->\n' + fixture, 'fixture.wxml')).join('\n'), /不允许/);
});

test('WXML ownership follows subpackages, components, imports and includes', () => {
  const contents = {
    'app.json': JSON.stringify({ pages: ['pages/library/index'], subPackages: [{ root: 'pkg', pages: ['home'] }] }),
    'pages/library/index.json': '{"usingComponents":{"example":"../../components/example/index"}}',
    'pages/library/index.wxml': '<import src="./rows.wxml" />',
    'pages/library/rows.wxml': '<include src="./caption.wxml" />',
    'pages/library/caption.wxml': '<view />',
    'pkg/home.wxml': '<view />',
    'components/example/index.wxml': '<slot />',
    'components/example/index.js': '',
    'components/example/demo.js': '',
    'pages/mirror/unused.wxml': '',
    'miniprogram_npm/tdesign-miniprogram/demo.wxml': '',
  };
  const scope = { ownUnregisteredTemplates: [], mirrorDirectories: ['pages/mirror', 'components/example'] };
  const files = Object.keys(contents);
  assert.deepEqual(sources(files, (file) => contents[file], scope), {
    templates: ['components/example/index.wxml', 'pages/library/caption.wxml', 'pages/library/index.wxml', 'pages/library/rows.wxml', 'pkg/home.wxml'],
    scripts: ['components/example/index.js'],
  });
  assert.throws(() => sources([...files, 'pages/unknown/index.wxml'], (file) => contents[file], scope), /WXML 未分类/);
});

test('actual commits use the index, and the CI command rejects violations after skipping the hook', { timeout: 120_000 }, (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'senche-quality-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const run = (command, args) => spawnSync(command, args, { cwd: repo, encoding: 'utf8', timeout: 70_000 });
  function write(file, content) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  function assertExit(result, code, pattern) {
    const output = result.stdout + result.stderr;
    assert.ifError(result.error);
    assert.equal(result.status, code, output);
    assert.match(output, pattern);
  }

  git('init', '-q');
  git('config', 'user.email', 'quality-test@example.invalid');
  git('config', 'user.name', 'Quality test');
  git('config', 'commit.gpgSign', 'false');
  for (const file of ['tools', '.githooks']) {
    cpSync(join(root, file), join(repo, file), {
      recursive: true, filter: (source) => !source.endsWith('/node_modules'),
    });
  }
  write('.gitignore', 'node_modules/\n');
  write('tools/quality/baseline.json', '{}\n');
  write('app.json', '{"pages":["pages/library/index"]}\n');
  const file = 'pages/library/index.wxml';
  const good = '<view>样品库</view>\n';
  const bad = '<view class="library" bind:tap="open">样品库</view>\n';
  write(file, good);
  git('add', '.');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Seed');
  const base = git('rev-parse', 'HEAD');
  git('config', 'core.hooksPath', '.githooks');

  write(file, bad);
  git('add', file);
  write(file, good);
  const index = git('write-tree');
  assertExit(run('git', ['commit', '-m', 'Reject staged violation']), 1, /逐属性换行/);
  assert.equal(git('write-tree'), index);
  assert.equal(readFileSync(join(repo, file), 'utf8'), good);
  assert.equal(git('rev-parse', 'HEAD'), base);

  git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture bypass');
  const ciArgs = ['--prefix', 'tools', 'run', 'check', '--', '--tree', 'HEAD', '--base', base];
  // Same immutable input and check command used by Actions.
  cpSync(join(root, 'tools/node_modules'), join(repo, 'tools/node_modules'), { recursive: true, verbatimSymlinks: true });
  assertExit(run('npm', ciArgs), 1, /逐属性换行/);

  write(file, '<view>样品</view>\n');
  git('add', file);
  write(file, bad);
  assertExit(run('git', ['commit', '-m', 'Accept staged correction']), 0, /Quality OK/);
  assert.equal(git('show', `HEAD:${file}`), '<view>样品</view>');
  assert.equal(readFileSync(join(repo, file), 'utf8'), bad);
  assertExit(run('npm', ciArgs), 0, /Quality OK/);

  write('tools/probe.ts', 'export function probe(value: any) { return value; }\n');
  git('add', 'tools/probe.ts');
  git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture TypeScript error');
  assertExit(run('npm', ciArgs), 1, /no-explicit-any/);
});
