import assert from 'node:assert/strict';
import { execFileSync, spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sources, type Scope } from './scope.ts';
import { checkTemplate } from './wxml.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(join(root, file), 'utf8');
const scopePath = 'tools/quality/wxml-scope.json';
// An isolated fixture owns its own inventory, so it must not inherit registrations that
// name this repository's templates: they would name a template the fixture does not have.
const fixtureScope = (): Scope => ({ ...(JSON.parse(read(scopePath)) as Scope), ownUnregisteredTemplates: [] });

test('WXML checks real templates and preserves support for WeChat-specific bindings', async () => {
  for (const file of ['pages/samples/index.wxml', 'components/sample-card/index.wxml']) {
    assert.deepEqual(await checkTemplate(read('apps/miniprogram/' + file), file), []);
  }

  // The built-in popup has a default slot and is used by the sample library.
  assert.match(read('apps/miniprogram/miniprogram_npm/tdesign-miniprogram/popup/popup.wxml'), /<slot\b/);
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
  const contents: Record<string, string> = {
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
  const contents: Record<string, string> = { 'app.json': JSON.stringify({ pages: ['pages/library/index'] }), 'pages/library/index.wxml': '<view />' };
  const registered = { ownUnregisteredTemplates: ['components/gone/index.wxml'], mirrorDirectories: [] };
  assert.throws(() => sources(Object.keys(contents), (file) => contents[file], registered), /未纳入检查树/);
});

function isolatedRepository(t: TestContext) {
  const repo = mkdtempSync(join(tmpdir(), 'senche-quality-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const run = (command: string, args: string[]) => spawnSync(command, args, { cwd: repo, encoding: 'utf8', timeout: 70_000 });
  // Windows resolves npm through the npm.cmd shim, which a shell is needed to launch.
  const npm = (args: string[]) => {
    const windows = process.platform === 'win32';
    return spawnSync(windows ? 'npm.cmd' : 'npm', args, {
      cwd: repo, encoding: 'utf8', timeout: 70_000, shell: windows, stdio: ['ignore', 'pipe', 'pipe'],
    });
  };
  function write(file: string, content: string | Buffer) {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), content);
  }
  function assertExit(result: SpawnSyncReturns<string>, code: number, pattern: RegExp) {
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
  write('.gitignore', 'node_modules\ndist/\nbuild/\n');

  function installQualityFiles() {
    const dependencies = join(root, 'tools', 'node_modules');
    for (const file of ['tools', '.githooks', 'tsconfig.base.json', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      cpSync(join(root, file), join(repo, file), { recursive: true, filter: (source) => source !== dependencies });
    }
    // pnpm packages resolve through the original virtual store outside tools/.
    symlinkSync(dependencies, join(repo, 'tools', 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    write(scopePath, JSON.stringify(fixtureScope(), null, 2) + '\n');
    // The fixture owns its pre-rule snapshot, like its baseline and scope configuration.
    write('tools/quality/legacy-javascript.json', '{"anchor":"","files":{}}\n');
  }
  function commitWithoutHook(message: string) {
    git('-c', 'core.hooksPath=/dev/null', 'commit', '-m', message);
    return git('rev-parse', 'HEAD');
  }
  function checkCommittedTree(base: string) {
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
  const scopeFile = 'tools/quality/wxml-scope.json';
  const good = '<view>样品库</view>\n';
  const bad = '<view class="library" bind:tap="open">样品库</view>\n';
  write(file, good);
  git('add', '.');
  const base = commitWithoutHook('Seed');

  write(file, bad);
  git('add', file);
  write(file, good);
  const unstagedScope = 'unstaged change to the scope config\n';
  write(scopeFile, unstagedScope);
  const index = git('write-tree');
  assertExit(run('git', ['commit', '-m', 'Reject staged violation']), 1, /逐属性换行/);
  assert.equal(git('write-tree'), index);
  assert.equal(readFileSync(join(repo, file), 'utf8'), good);
  assert.equal(readFileSync(join(repo, scopeFile), 'utf8'), unstagedScope);
  assert.equal(git('rev-parse', 'HEAD'), base);

  commitWithoutHook('Fixture bypass');
  assertExit(checkCommittedTree(base), 1, /逐属性换行/);

  const mixedText = '<view>样品  <text>{{name}}</text>  入库</view>\n';
  write(file, mixedText);
  git('add', file);
  write(file, bad);
  assertExit(run('git', ['commit', '-m', 'Accept staged correction']), 0, /Quality OK/);
  assert.equal(run('git', ['show', `HEAD:${file}`]).stdout, mixedText);
  assert.equal(readFileSync(join(repo, file), 'utf8'), bad);
  assert.equal(readFileSync(join(repo, scopeFile), 'utf8'), unstagedScope);
  assertExit(checkCommittedTree(base), 0, /Quality OK/);

  write('tools/probe.ts', 'export function probe(value: any) { return value; }\n');
  git('add', 'tools/probe.ts');
  commitWithoutHook('Fixture TypeScript error');
  assertExit(checkCommittedTree(base), 1, /no-explicit-any/);
});

test('new first-party JS is rejected while legacy JS edits, TypeScript and excluded paths pass', { timeout: 120_000 }, (t) => {
  const { git, run, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree } = isolatedRepository(t);
  installQualityFiles();
  const scopeFile = 'tools/quality/wxml-scope.json';
  const existingMirrors = { ownUnregisteredTemplates: [], mirrorDirectories: ['pages/mirror'] };
  write(scopeFile, JSON.stringify(existingMirrors));
  write('tools/quality/baseline.json', '{}\n');
  write('app.json', '{}\n');
  write('config/legacy.js', 'module.exports = {};\n');
  git('add', '.');
  const base = commitWithoutHook('Existing JS and mirror configuration');

  write('config/legacy.js', 'module.exports = { ready: true };\n');
  write('tools/probe.ts', 'export const ready: boolean = true;\n');
  write('tools/dist/generated.js', 'generatedCode();\n');
  write('vendor/library.js', 'thirdPartyLibrary();\n');
  write('pages/mirror/example.cjs', 'thirdPartyExample();\n');
  git('add', '.');
  assertExit(run('git', ['commit', '-m', 'Allow existing and excluded scripts']), 0, /Quality OK/);
  assertExit(checkCommittedTree(base), 0, /Quality OK/);

  // A scope change in the candidate tree cannot classify its own addition as legacy.
  write(scopeFile, JSON.stringify({ ...existingMirrors, mirrorDirectories: ['pages/mirror', 'tools/new-scope'] }));
  write('app-new.js', 'module.exports = {};\n');
  write('app.json', '{"pages":["pages/mirror/owned"]}\n');
  write('pages/mirror/owned.wxml', '<view />\n');
  write('pages/mirror/owned.jsx', 'export default {};\n');
  for (const extension of ['js', 'mjs', 'cjs', 'jsx']) {
    write(`tools/new-scope/probe.${extension}`, 'module.exports = {};\n');
  }
  git('add', '.');
  const rule = /tools\/new-scope\/probe\.js: 新增自有 JavaScript/;
  assertExit(run('git', ['commit', '-m', 'Reject new JavaScript']), 1, rule);
  commitWithoutHook('Fixture with added first-party JavaScript');
  const result = checkCommittedTree(base);
  assertExit(result, 1, rule);
  assert.match(result.stderr, /app-new\.js: 新增自有 JavaScript/);
  assert.match(result.stderr, /pages\/mirror\/owned\.jsx: 新增自有 JavaScript/);
  for (const extension of ['mjs', 'cjs', 'jsx']) {
    assert.ok(result.stderr.includes(`tools/new-scope/probe.${extension}: 新增自有 JavaScript`));
  }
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
  const oldBaseline: Record<string, string> = {};
  for (const file of [legacyScript, obsoleteScript]) {
    const content = execFileSync('git', ['show', `${initialSource}:${file}`], { cwd: root });
    write(file, content);
    oldBaseline[file] = createHash('sha256').update(content).digest('hex');
  }
  git('add', '.');
  const beforeAdoption = commitWithoutHook('Target without quality configuration');

  installQualityFiles();
  const writeJson = (file: string, data: object) => write(file, JSON.stringify(data, null, 2) + '\n');
  const scope = fixtureScope();
  writeJson(baselinePath, oldBaseline);
  git('add', '.');
  assertExit(run('git', ['commit', '-m', 'Introduce quality configuration']), 0, /Quality OK/);
  const afterAdoption = git('rev-parse', 'HEAD');
  assertExit(checkCommittedTree(beforeAdoption), 0, /Quality OK/);

  function checkRejection(message: string, expected: RegExp, checkDiff?: (diff: string) => void) {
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

  await t.test('editing a baselined file cannot renew its exemption', () => {
    const old = readFileSync(join(root, legacyScript), 'utf8');
    const changed = old + '\n';
    write(legacyScript, changed);
    writeJson(baselinePath, { ...oldBaseline, [legacyScript]: createHash('sha256').update(changed).digest('hex') });
    checkRejection('Renew old exemption', /services\/mock-api\.js: 存量基线不得新增或更新豁免/);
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

test('pre-rule JavaScript is grandfathered by path and content only', { timeout: 180_000 }, (t) => {
  const { repo, git, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree } = isolatedRepository(t);
  const legacyPath = 'tools/quality/legacy-javascript.json';
  const digest = (file: string) => createHash('sha256').update(readFileSync(join(repo, file))).digest('hex');
  const preRule = 'module.exports = { ready: true };\n';
  const cloudFunction = 'cloudfunctions/warehouse/index.js';
  const cloudFunctionSource = 'exports.main = async (event) => event;\n';

  write('app.json', '{}\n');
  write('config/legacy.js', preRule);
  write(cloudFunction, cloudFunctionSource);
  git('add', '--all');
  // The fixed pre-rule commit: everything here was written before the TypeScript rule existed.
  const anchor = commitWithoutHook('Sources written before the TypeScript rule');

  installQualityFiles();
  // The target branch does not carry those files, so each one reads as new against it.
  rmSync(join(repo, 'config/legacy.js'));
  rmSync(join(repo, cloudFunction));
  rmSync(join(repo, legacyPath));
  write('tools/quality/baseline.json', '{}\n');
  git('add', '--all');
  const base = commitWithoutHook('Adopt the TypeScript rule without a pre-rule snapshot');

  const snapshot = (files: Record<string, string>, anchorCommit = anchor) =>
    write(legacyPath, JSON.stringify({ anchor: anchorCommit, files }, null, 2) + '\n');
  // A cloud function is grandfathered like any other pre-rule script: by path and content against
  // the anchor commit. No directory is exempt, so nothing is granted by living under cloudfunctions/.
  const recorded = () => ({ 'config/legacy.js': digest('config/legacy.js'), [cloudFunction]: digest(cloudFunction) });
  write('config/legacy.js', preRule);
  write(cloudFunction, cloudFunctionSource);
  snapshot(recorded());
  git('add', '--all');
  commitWithoutHook('Record the pre-rule snapshot');
  const adopted = git('rev-parse', 'HEAD');
  assertExit(checkCommittedTree(base), 0, /Quality OK/);

  function reject(message: string, expected: RegExp, target = base) {
    git('add', '--all');
    commitWithoutHook(message);
    const result = checkCommittedTree(target);
    assertExit(result, 1, expected);
    git('reset', '--hard', adopted);
    return result;
  }
  write('config/legacy.js', 'module.exports = { ready: false };\nreviewUndefinedFunction();\n');
  const rewritten = reject('Rewrite grandfathered JavaScript', /config\/legacy\.js: 新增自有 JavaScript/);
  assert.match(rewritten.stderr, /config\/legacy\.js: 存量 JavaScript 豁免已过期/);
  // The exemption only covers the new-path rule; the original lint still runs.
  assert.match(rewritten.stderr, /reviewUndefinedFunction' is not defined\. \(no-undef\)/);

  git('mv', 'config/legacy.js', 'config/moved.js');
  const moved = reject('Move grandfathered JavaScript', /config\/moved\.js: 新增自有 JavaScript/);
  assert.doesNotMatch(moved.stderr, /config\/legacy\.js: 存量 JavaScript 豁免/);

  write('config/brand-new.js', 'module.exports = {};\n');
  reject('Add new first-party JavaScript', /config\/brand-new\.js: 新增自有 JavaScript/);

  // The unchanged recorded cloud function in `adopted` is the positive case; a new, moved or
  // rewritten one is still reported, and the existing lint still runs on it.
  write('cloudfunctions/shipping/index.js', 'exports.main = async (event) => event;\n');
  reject('Add a new cloud function', /cloudfunctions\/shipping\/index\.js: 新增自有 JavaScript/);

  write('cloudfunctions/shipping/broken.js', 'exports.main = () => reviewUndefinedFunction();\n');
  const newCloudFunction = reject('Keep linting a new cloud function', /cloudfunctions\/shipping\/broken\.js: 新增自有 JavaScript/);
  assert.match(newCloudFunction.stderr,
    /cloudfunctions\/shipping\/broken\.js: 1:\d+ 'reviewUndefinedFunction' is not defined\. \(no-undef\)/);

  git('mv', cloudFunction, 'cloudfunctions/warehouse/moved.js');
  reject('Move a grandfathered cloud function', /cloudfunctions\/warehouse\/moved\.js: 新增自有 JavaScript/);

  write(cloudFunction, 'exports.main = async (event) => reviewUndefinedFunction(event);\n');
  const rewrittenCloudFunction = reject('Rewrite a grandfathered cloud function',
    /cloudfunctions\/warehouse\/index\.js: 新增自有 JavaScript/);
  assert.match(rewrittenCloudFunction.stderr, /cloudfunctions\/warehouse\/index\.js: 存量 JavaScript 豁免已过期/);
  assert.match(rewrittenCloudFunction.stderr,
    /cloudfunctions\/warehouse\/index\.js: 1:\d+ 'reviewUndefinedFunction' is not defined\. \(no-undef\)/);

  // An entry cannot be new: it must already exist at the recorded pre-rule commit.
  snapshot({ ...recorded(), 'config/extra.js': digest('config/legacy.js') });
  reject('Record a path the pre-rule commit never held', /config\/extra\.js: 存量 JavaScript 豁免不得新增或更新/);

  snapshot({ ...recorded(), 'config/other.js': digest('config/legacy.js') });
  reject('Grow the snapshot after adoption', /config\/other\.js: 存量 JavaScript 豁免不得新增或更新/, adopted);

  snapshot(recorded(), base);
  reject('Swap the anchor commit', /锚定提交不得更换/, adopted);

  assertExit(checkCommittedTree(base), 0, /Quality OK/);
});

test('native workspace relocation preserves scope and rejects new JavaScript in its package', (t) => {
  const { repo, git, write, assertExit, installQualityFiles, commitWithoutHook, checkCommittedTree } = isolatedRepository(t);
  installQualityFiles();
  write('tools/quality/baseline.json', '{}\n');
  write('app.json', '{"pages":["pages/library/index"]}\n');
  write('pages/library/index.wxml', '<view />\n');
  write('pages/library/index.js', 'Page({});\n');
  git('add', '.');
  const base = commitWithoutHook('Native project at repository root');
  mkdirSync(join(repo, 'apps/miniprogram'), { recursive: true });
  git('mv', 'app.json', 'pages', 'apps/miniprogram/');
  commitWithoutHook('Relocate native package');
  assertExit(checkCommittedTree(base), 0, /Quality OK/);
  write('apps/miniprogram/pages/library/new.js', 'module.exports = {};\n');
  git('add', '.');
  commitWithoutHook('New native JavaScript');
  assertExit(checkCommittedTree(base), 1, /pages\/library\/new\.js: 新增自有 JavaScript/);
});
