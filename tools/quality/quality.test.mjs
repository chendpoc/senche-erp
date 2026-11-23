import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sources } from './scope.mjs';
import { checkTemplate } from './wxml.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file) => readFileSync(join(root, file), 'utf8');
const scopePath = 'tools/quality/wxml-scope.json';
// An isolated fixture owns its own inventory, so it must not inherit registrations that
// name this repository's templates: they would name a template the fixture does not have.
const fixtureScope = () => ({ ...JSON.parse(read(scopePath)), ownUnregisteredTemplates: [] });

test('WXML checks real templates and preserves support for WeChat-specific bindings', async () => {
  for (const file of ['pages/samples/index.wxml', 'components/sample-card/index.wxml']) {
    assert.deepEqual(await checkTemplate(read(file), file), []);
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

test('a registration that names no present template stays an error', () => {
  const contents = { 'app.json': JSON.stringify({ pages: ['pages/library/index'] }), 'pages/library/index.wxml': '<view />' };
  const registered = { ownUnregisteredTemplates: ['components/gone/index.wxml'], mirrorDirectories: [] };
  assert.throws(() => sources(Object.keys(contents), (file) => contents[file], registered), /未纳入检查树/);
});

function isolatedRepository(t) {
  const repo = mkdtempSync(join(tmpdir(), 'senche-quality-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const run = (command, args) => spawnSync(command, args, { cwd: repo, encoding: 'utf8', timeout: 70_000 });
  // Windows resolves npm through the npm.cmd shim, which a shell is needed to launch.
  const npm = (args) => {
    const windows = process.platform === 'win32';
    return spawnSync(windows ? 'npm.cmd' : 'npm', args, {
      cwd: repo, encoding: 'utf8', timeout: 70_000, shell: windows, stdio: ['ignore', 'pipe', 'pipe'],
    });
  };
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
  git('config', 'core.hooksPath', '.githooks');
  write('.gitignore', 'node_modules/\n');

  function installQualityFiles() {
    for (const file of ['tools', '.githooks']) {
      cpSync(join(root, file), join(repo, file), { recursive: true, verbatimSymlinks: true });
    }
    write(scopePath, JSON.stringify(fixtureScope(), null, 2) + '\n');
  }
  function commitWithoutHook(message) {
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  function checkCommittedTree(base) {
    return npm(['--prefix', 'tools', 'run', 'check', '--', '--tree', 'HEAD', '--base', base]);
  }
  return { repo, git, run, npm, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree };
}

test('actual commits use the index, and the CI command rejects violations after skipping the hook', { timeout: 120_000 }, (t) => {
  const { repo, git, run, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree } = isolatedRepository(t);
  installQualityFiles();
  write('tools/quality/baseline.json', '{}\n');
  write('app.json', '{"pages":["pages/library/index"]}\n');
  const file = 'pages/library/index.wxml';
  const good = '<view>样品库</view>\n';
  const bad = '<view class="library" bind:tap="open">样品库</view>\n';
  write(file, good);
  git('add', '.');
  const base = commitWithoutHook('Seed');

  write(file, bad);
  git('add', file);
  write(file, good);
  const index = git('write-tree');
  assertExit(run('git', ['commit', '-m', 'Reject staged violation']), 1, /逐属性换行/);
  assert.equal(git('write-tree'), index);
  assert.equal(readFileSync(join(repo, file), 'utf8'), good);
  assert.equal(git('rev-parse', 'HEAD'), base);

  commitWithoutHook('Fixture bypass');
  assertExit(checkCommittedTree(base), 1, /逐属性换行/);

  write(file, '<view>样品</view>\n');
  git('add', file);
  write(file, bad);
  assertExit(run('git', ['commit', '-m', 'Accept staged correction']), 0, /Quality OK/);
  assert.equal(git('show', `HEAD:${file}`), '<view>样品</view>');
  assert.equal(readFileSync(join(repo, file), 'utf8'), bad);
  assertExit(checkCommittedTree(base), 0, /Quality OK/);

  write('tools/probe.ts', 'export function probe(value: any) { return value; }\n');
  git('add', 'tools/probe.ts');
  commitWithoutHook('Fixture TypeScript error');
  assertExit(checkCommittedTree(base), 1, /no-explicit-any/);
});

test('scope cannot shrink against targets with or without quality configuration', { timeout: 120_000 }, async (t) => {
  const { git, run, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree } = isolatedRepository(t);
  const initialSource = '9e07c1bfeeef58a3bef5a1ce1b65c1a363654a49';
  git('fetch', '--quiet', '--no-tags', '--depth=1', root, initialSource);

  const baselinePath = 'tools/quality/baseline.json';
  const cleanScript = 'config/cloudbase.js';
  const legacyScript = 'services/mock-api.js';
  const mirrorScript = 'pages/action-sheet/mock-api.js';
  const obsoleteScript = 'utils/gulpError.js';
  const retiredTemplate = 'pages/retired/index.wxml';
  write('app.json', '{"pages":["pages/library/index","pages/retired/index"]}\n');
  write('pages/library/index.wxml', '<view />\n');
  write(retiredTemplate, '<view />\n');
  write('pages/action-sheet/demo.wxml', '<view />\n');
  write(cleanScript, 'module.exports = {};\n');
  const oldBaseline = {};
  for (const file of [legacyScript, obsoleteScript]) {
    const content = execFileSync('git', ['show', `${initialSource}:${file}`], { cwd: root });
    write(file, content);
    oldBaseline[file] = createHash('sha256').update(content).digest('hex');
  }
  git('add', '.');
  const beforeAdoption = commitWithoutHook('Target without quality configuration');

  installQualityFiles();
  const writeJson = (file, data) => write(file, JSON.stringify(data, null, 2) + '\n');
  const scope = fixtureScope();
  writeJson(baselinePath, oldBaseline);
  git('add', '.');
  assertExit(run('git', ['commit', '-m', 'Introduce quality configuration']), 0, /Quality OK/);
  const afterAdoption = git('rev-parse', 'HEAD');
  assertExit(checkCommittedTree(beforeAdoption), 0, /Quality OK/);

  function checkRejection(message, expected, checkDiff) {
    git('add', '.');
    checkDiff?.(git('diff', '--cached', '--find-renames', '--name-status'));
    assertExit(run('git', ['commit', '-m', message]), 1, expected);
    commitWithoutHook(message);
    for (const base of [beforeAdoption, afterAdoption]) {
      assertExit(checkCommittedTree(base), 1, expected);
    }
  }

  await t.test('config reclassification with baseline untouched is rejected', () => {
    writeJson(scopePath, { ...scope, mirrorDirectories: [...scope.mirrorDirectories, 'config'] });
    write(cleanScript, 'reviewUndefinedFunction();\n');
    checkRejection('Hide config violation', /config\/cloudbase\.js: 检查范围不得缩小/);
  });
  git('reset', '--hard', afterAdoption);

  await t.test('services reclassification with baseline removed is rejected', () => {
    writeJson(scopePath, { ...scope, mirrorDirectories: [...scope.mirrorDirectories, 'services'] });
    writeJson(baselinePath, { [obsoleteScript]: oldBaseline[obsoleteScript] });
    write(legacyScript, 'reviewUndefinedFunction();\n');
    checkRejection('Hide service violation and remove baseline', /services\/mock-api\.js: 检查范围不得缩小/);
  });
  git('reset', '--hard', afterAdoption);

  await t.test('a retained WXML file cannot be dropped by unregistering and reclassifying it', () => {
    write('app.json', '{"pages":["pages/library/index"]}\n');
    writeJson(scopePath, { ...scope, mirrorDirectories: [...scope.mirrorDirectories, 'pages/retired'] });
    checkRejection('Hide unregistered but retained template', /pages\/retired\/index\.wxml: 检查范围不得缩小/);
  });
  git('reset', '--hard', afterAdoption);

  function moveLegacyScript() {
    git('mv', legacyScript, mirrorScript);
    writeJson(baselinePath, { [obsoleteScript]: oldBaseline[obsoleteScript] });
  }

  await t.test('an exact rename into an excluded mirror is rejected', () => {
    moveLegacyScript();
    checkRejection('Move service to mirror', /pages\/action-sheet\/mock-api\.js: 删除受检文件时/, (diff) => {
      assert.match(diff, /^R100\tservices\/mock-api\.js\tpages\/action-sheet\/mock-api\.js$/m);
    });
  });
  git('reset', '--hard', afterAdoption);

  await t.test('a rewritten move into a mirror is rejected even when Git reports an addition and a deletion', () => {
    moveLegacyScript();
    write(mirrorScript, 'reviewUndefinedFunction();\n');
    checkRejection('Rewrite service in mirror', /pages\/action-sheet\/mock-api\.js: 删除受检文件时/, (diff) => {
      assert.match(diff, /^A\tpages\/action-sheet\/mock-api\.js$/m);
      assert.match(diff, /^D\tservices\/mock-api\.js$/m);
    });
  });
  git('reset', '--hard', afterAdoption);

  await t.test('deleting a file and repairing a baselined file allow their entries to be removed', () => {
    write('app.json', '{"pages":["pages/library/index"]}\n');
    git('rm', retiredTemplate, obsoleteScript);
    write(legacyScript, 'module.exports = {};\n');
    writeJson(baselinePath, {});
    git('add', '.');
    assertExit(run('git', ['commit', '-m', 'Remove obsolete files and repair service']), 0, /Quality OK/);
    for (const base of [beforeAdoption, afterAdoption]) {
      assertExit(checkCommittedTree(base), 0, /Quality OK/);
    }
  });
});
