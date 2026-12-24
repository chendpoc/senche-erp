import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../../', import.meta.url));
function commitFixture(repo: string) {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
    '-c', 'core.hooksPath=.no-hooks', 'commit', '-qm', 'fixture');
}

function context(...args: string[]) {
  return spawnSync(process.execPath, ['scripts/context.ts', ...args], { cwd, encoding: 'utf8' });
}

test('index routes business topics and Web requirement IDs', () => {
  assert.match(context('topic', '样品入库').stdout, /sample-receive/);
  const web = context('topic', 'SMP-009').stdout;
  for (const file of ['PLAN.md', 'acceptance.md', '02-samples.md']) assert.ok(web.includes(file));
  assert.equal(context('topic', 'NO-MATCH-XYZ').status, 1);
});

test('symbol and error searches support scoped expansion and literal matching', () => {
  const file = 'apps/miniprogram/services/warehouse-api.js';
  const result = context('symbol', 'getLibraryPage', file);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /function getLibraryPage/);
  assert.equal(result.stdout.trim().split('\n').length, 1);
  assert.equal(context('symbol', 'get.*Page', file).status, 1);
  const errors = context('error', 'VERSION_CONFLICT', 'packages/database/src/sql/109_sample_dossier.sql', '--all');
  assert.ok(errors.stdout.trim().split('\n').length >= 2);
});

test('run preserves arguments, combined output and exit status', () => {
  for (const status of [0, 7]) {
    const result = context('run', process.execPath, '-e',
      'console.log(process.argv[1]); console.log("x".repeat(4000)); console.error("Error: marker"); process.exitCode=' + status,
      '--', '--all');
    const log = result.stdout.split('\n')[0].slice('日志 '.length);
    assert.match(log, /senche-[\w-]+\/output.log$/);
    try {
      assert.equal(result.status, status);
      assert.ok(result.stdout.length < 1000);
      assert.match(result.stdout, /Error: marker/);
      assert.match(readFileSync(log, 'utf8'), /^--all\nx{4000}\nError: marker/);
    } finally {
      rmSync(dirname(log), { recursive: true });
    }
  }
});

test('read resolves live JS/TS definitions and never guesses between names', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'senche-functions-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  function read(...args: string[]) {
    return spawnSync(process.execPath, [join(cwd, 'scripts/context.ts'), 'read', ...args],
      { cwd: repo, encoding: 'utf8', env: { ...process.env, TMPDIR: repo, TMP: repo, TEMP: repo } });
  }
  const save = (code: string) => writeFileSync(join(repo, 'sample.ts'), code);
  const initial = [
    'export function screen() {',
    '  async function load(id: number) {',
    '    const rows = await query(id);',
    '    const allowed = rows.filter(row => row.active);',
    '    const ids = allowed.map(row => row.id);',
    '    const count = ids.length;',
    '    const visible = count > 0;',
    '    const result = { visible, count, ids };',
    '    return result;',
    '  }',
    '  return load;',
    '}',
    'export const twice = (n: number) => n * 2;',
  ].join('\n');
  save(initial);
  assert.equal(read().status, 2);
  assert.equal(read('sample.ts', 'load:abc').status, 2);
  assert.equal(read('sample.ts', 'load:0').status, 2);
  assert.equal(read('sample.ts', 'load', '--since', '../bad').status, 2);
  const first = read('sample.ts', 'load', '--track');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /sample.ts:2-10 --since/);
  assert.doesNotMatch(first.stdout, /return load|twice/);
  const id = first.stdout.match(/--since (\w+)/)![1];
  const since = (key: string) => read('sample.ts', 'load', '--since', key);
  save('\n' + initial);
  assert.match(since(id).stdout, /:3-11 未变化/);
  assert.match(read('sample.ts', 'load').stdout, /async function load/);
  assert.match(read('sample.ts', 'twice', '--since', id).stdout, /export const twice/);
  save(initial.replace('count > 0', 'count > 5'));
  const changed = since(id);
  assert.match(changed.stdout, /@@ .*@@/);
  assert.match(changed.stdout, /- +const visible = count > 0/);
  assert.match(changed.stdout, /\+ +const visible = count > 5/);
  assert.match(since(id).stdout, /count > 5/);
  assert.match(since(changed.stdout.match(/--since (\w+)/)![1]).stdout, /未变化/);
  save(initial + '\nfunction load() {}');
  assert.match(since(id).stderr, /load:2 load:14/);
  assert.match(read('sample.ts', 'load:14').stdout, /function load\(\) \{\}/);
  save(initial.replace('function load', 'function refresh'));
  assert.equal(since(id).status, 1);
  save(initial + '\nfunction broken(');
  assert.match(since(id).stderr, /语法错误/);
  mkdirSync(join(repo, 'nested'));
  writeFileSync(join(repo, 'nested/sample.ts'), initial);
  assert.match(read('sample.ts', 'load').stderr, /完整相对路径/);
  assert.match(read('nested/sample.ts', 'load', '--since', id).stdout, /async function load/);
  writeFileSync(join(repo, 'page.js'), 'Page({ async load() { return "live"; } });');
  assert.match(read('page.js', 'load').stdout, /async load\(\)/);
});

test('receipt trace resolves the working tree and separates historical candidates', () => {
  const brief = context('trace', '签收重试');
  assert.equal(brief.status, 0, brief.stdout + brief.stderr);
  assert.match(brief.stdout, /页面 .*sample-receive\/index.js:\d+(,\d+)+ .*已确认跳过/);
  assert.match(brief.stdout, /401 或 SESSION_REVOKED/);
  assert.match(brief.stdout, /131_mini_submit_scope.sql:\d+/);
  assert.match(brief.stdout, /receipt-sheet.test.ts:\d+,\d+/);
  assert.match(brief.stdout, /shared-mini-stage.test.ts:\d+/);
  assert.match(brief.stdout, /另有 \d+ 行/);
  const full = context('trace', '入库重试', '--all');
  assert.equal(full.status, 0);
  assert.ok(full.stdout.startsWith(brief.stdout.split('另有 ')[0]));
  assert.match(full.stdout, /sql\/022_inbound.sql:.*定义[\s\S]*shared-sql\/131_mini_submit_scope.sql:.*定义/);
  assert.equal(context('trace', '未知业务').status, 1);
  assert.equal(context('trace').status, 2);
});

test('trace refreshes line numbers and drops summaries for broken references', t => {
  const repo = mkdtempSync(join(tmpdir(), 'senche-trace-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const save = (file: string, text: string) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true });
    writeFileSync(join(repo, file), text);
  };
  const run = () => spawnSync(process.execPath, [join(cwd, 'scripts/context.ts'), 'trace', '签收重试', '--all'],
    { cwd: repo, encoding: 'utf8' });
  const index = ['## 签收重试 / 入库重试', '- 页面 `page.js` `retry` 原批次',
    ...['客户端', '云函数', '共享服务', '身份校验'].map(name => '- ' + name + ' `source.js` `call()`'),
    '- 迁移 `stock_v1`',
    ...['页面测试', '共享服务测试', '数据库候选测试'].map(name => '- ' + name + ' `x.test.ts` `case`'),
  ].join('\n');
  save('docs/architecture.md', index);
  save('source.js', 'call()');
  save('x.test.ts', "test('case', () => {})");
  save('packages/database/src/sql/001_stock.sql', 'CREATE FUNCTION stock_v1()\nALTER FUNCTION stock_v1() RENAME TO stock_v2;');
  save('packages/database/src/shared-sql/002_stock.sql', "SELECT pg_get_functiondef('stock_v1'::regproc)");
  const original = 'function retry() {}';
  save('page.js', original);
  save('.nvmrc', '24.18.0');
  const related = ['apps/miniprogram/services/server-api.ts', 'packages/database/src/shared-sql/119_upload_attempts.sql',
    'packages/database/src/sql/052_receipt_commands.sql'];
  for (const file of related) save(file, '');
  commitFixture(repo);
  for (const file of related) save(file, '// changed ' + file);
  const review = spawnSync(process.execPath, [join(cwd, 'scripts/context.ts'), 'task', '签收重试', '--review'],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(review.status, 0, review.stderr);
  for (const file of related) assert.ok(review.stdout.includes('+// changed ' + file), file);
  const first = run();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /page.js:1 原批次/);
  assert.match(first.stdout, /1定义.*2重命名[\s\S]*1动态候选/);
  save('page.js', '\n' + original);
  assert.match(run().stdout, /page.js:2 原批次/);
  for (const change of ['', original + '\n' + original, 'function retry(']) {
    save('page.js', change);
    const result = run();
    assert.equal(result.status, 1);
    assert.match(result.stdout, /待核验 page.js/);
    assert.doesNotMatch(result.stdout, /原批次/);
  }
  save('page.js', original);
  save('x.test.ts', "// test('case', () => {})\ntest('renamed', () => {})");
  assert.match(run().stdout, /待核验 x.test.ts case 未命中/);
  save('x.test.ts', "test('case', () => {}); function broken(");
  assert.match(run().stdout, /待核验 x.test.ts 语法错误/);
  save('x.test.ts', "test('case', () => {})");
  save('packages/database/src/shared-sql/003_new.sql', 'GRANT EXECUTE ON FUNCTION stock_v1() TO someone;');
  assert.match(run().stdout, /003_new.sql:1授权引用/);
  save('docs/architecture.md', index.replace(/- 页面 .*\n/, ''));
  assert.match(run().stdout, /待核验 缺少层级 页面/);
});

test('receipt tasks assemble live development, debugging and review evidence', t => {
  const dev = context('task', '签收重试', '--dev', '--all', '--track');
  assert.equal(dev.status, 0, dev.stderr);
  const id = dev.stdout.match(/--since (\w{6})/)![1];
  t.after(() => rmSync(join(tmpdir(), 'senche-read-' + id), { recursive: true, force: true }));
  for (const term of ['receiptPage(', 'function pickShelf', 'const flower', 'const confirm', 'const fieldEvent',
    'const tapRow', 'async receiveAndStock', 'test(\'合并签收返回', 'mini-module-resolver.ts'])
    assert.ok(dev.stdout.includes(term), term);
  assert.doesNotMatch(dev.stdout, /已截断|SELECT \* INTO prior/);
  const same = context('task', '签收重试', '--dev', '--all', '--since', id);
  assert.equal(same.status, 0);
  assert.match(same.stdout, /未变化/);
  const debug = context('task', '入库重试', '--debug', '--all');
  assert.equal(debug.status, 0, debug.stderr);
  for (const term of ['return sharedMiniStage(event', 'openGate(reason)', 'prior.payload_digest', 'INSERT INTO biz_receipt_batch',
    'confirmed.status === 401', 'onAdmissionLost(error)', 'supportsSharedMiniStage(env:', 'submitScope'])
    assert.ok(debug.stdout.includes(term), term);
  assert.doesNotMatch(debug.stdout, /已截断|const flower/);
  const review = context('task', '入库重试', '--review');
  assert.equal(review.status, 0, review.stderr);
  assert.match(review.stdout, /索引文件差异/);
  assert.equal(context('task', '签收重试', '--unknown').status, 2);
  assert.equal(context('task', '签收重试', '--debug', '--since', '../../').status, 2);
  assert.equal(context('task', '未知场景', '--dev').status, 1);
});

test('failed command summaries retain the first failure location before a long tail', () => {
  const result = context('run', process.execPath, '-e',
    "console.error('✖ retry failed\\ntest at tests/receipt-sheet.test.ts:490:1\\nAssertionError: wrong batch'); console.log('more\\n'.repeat(80)); process.exitCode=1");
  const log = result.stdout.split('\n')[0].slice('日志 '.length);
  try {
    assert.equal(result.status, 1);
    assert.match(result.stdout, /✖ retry failed\ntest at tests\/receipt-sheet.test.ts:490:1\nAssertionError: wrong batch/);
    assert.equal(readFileSync(log, 'utf8').split('more').length, 81);
  } finally {
    rmSync(dirname(log), { recursive: true, force: true });
  }
});

test('fix runs the local pair first and expands only page failures', t => {
  const repo = mkdtempSync(join(tmpdir(), 'senche-fix-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  for (const dir of ['docs', 'tests/helpers']) mkdirSync(join(repo, dir), { recursive: true });
  const save = (file: string, text: string) => writeFileSync(join(repo, file), text);
  save('.nvmrc', '24.18.0');
  save('docs/architecture.md', ['## 签收重试 / 入库重试', '- 页面 `page.js` `retryStock`',
    '- 页面测试 `tests/receipt-sheet.test.ts` `page case`'].join('\n'));
  save('page.js', 'function retryStock() {}\nfunction receiveAndStock() {}');
  save('tests/helpers/mini-module-resolver.ts', '');
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: repo, TMP: repo, TEMP: repo };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args: string[]) => spawnSync(process.execPath, [join(cwd, 'scripts/context.ts'), 'task', ...args],
    { cwd: repo, encoding: 'utf8', env });
  const page = 'tests/receipt-sheet.test.ts';
  const shared = 'tests/shared-mini-stage.test.ts';
  const example = (fail: boolean) => "const test = require('node:test');\ntest('page case', () => {" + (fail ? "throw Error('retry')" : '') + '});';
  save(shared, '');
  save(page, example(false));
  const pass = run('签收重试', '--fix');
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.doesNotMatch(pass.stdout, /receiveAndStock/);
  save(page, example(true));
  const fail = run('入库重试', '--fix');
  assert.equal(fail.status, 1);
  assert.match(fail.stdout, /ℹ fail 1[\s\S]+退出码 1[\s\S]+function receiveAndStock/);
  assert.doesNotMatch(fail.stdout, /SQL|共享服务/);
  save(shared, "throw Error('service')");
  save(page, example(false));
  const service = run('签收重试', '--fix');
  assert.equal(service.status, 1);
  assert.doesNotMatch(service.stdout, /receiveAndStock/);
  for (const args of [['未知', '--fix'], ['签收重试', '--fix', '--track']]) {
    const invalid = run(...args);
    assert.equal(invalid.status, 2);
    assert.doesNotMatch(invalid.stdout, /日志/);
  }
});

test('task scopes resolve live functions, tests and cross-layer branches', () => {
  for (const [name, file, implementation, extra] of [
    ['审核', 'dossier-contract', 'function reviewSummary', 'd.decisions:='],
    ['库存', 'shelf-stock', 'function shelfStock', 'GROUP BY u.shelf_id'],
    ['权限', 'sample-xlsx', 'user.sampleExport !== true', 'user.sampleExport = access.permissions'],
    ['台账', 'shared-mini-stage', "return failure('EXPORT_STALE')", 'RETURN senche.stage_mini_ledger_v1'],
  ]) {
    const trace = context('trace', name);
    assert.equal(trace.status, 0, trace.stderr);
    assert.ok(trace.stdout.includes('待核验'));
    assert.match(trace.stdout, new RegExp('tests/' + file + '\\.test\\.ts:\\d+-\\d+'));
    assert.ok(!trace.stdout.includes(implementation));
    for (const mode of ['--dev', '--debug']) {
      const result = context('task', name, mode);
      assert.equal(result.status, 0, result.stderr);
      assert.ok(result.stdout.includes(implementation), name);
      assert.equal(result.stdout.includes(extra), mode === '--debug', name);
      assert.ok(result.stdout.includes('--test tests/' + file + '.test.ts'));
      assert.doesNotMatch(result.stdout, /已截断/);
    }
  }
});

test('stock snapshots, review, failed reproduction and stale anchors stay scoped', t => {
  const repo = mkdtempSync(join(tmpdir(), 'senche-stock-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo });
  git('init', '-q');
  const page = 'apps/miniprogram/pages/shelves/index.ts';
  const file = 'tests/shelf-stock.test.ts';
  const save = (name: string, text: string) => {
    mkdirSync(dirname(join(repo, name)), { recursive: true });
    writeFileSync(join(repo, name), text);
  };
  for (const name of [page, file, '.nvmrc', 'apps/miniprogram/services/shelf-stock.ts',
    'packages/database/src/sql/052_receipt_commands.sql']) save(name, readFileSync(join(cwd, name), 'utf8'));
  save('tests/helpers/mini-module-resolver.ts', '');
  save('outside.ts', '');
  commitFixture(repo);
  const tmp = join(repo, '.git');
  const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args: string[]) => spawnSync(process.execPath, [join(cwd, 'scripts/context.ts'), 'task', '库存', ...args],
    { cwd: repo, env, encoding: 'utf8' });
  const first = run('--debug', '--track');
  assert.equal(first.status, 0, first.stderr);
  const id = first.stdout.match(/--since (\w{6})/)![1];
  assert.match(run('--debug', '--since', id).stdout, /未变化/);
  const original = readFileSync(join(repo, file), 'utf8');
  save(file, original.replace('quantity: 4', 'quantity: 7'));
  save('outside.ts', 'const unrelated = 1;');
  assert.match(run('--debug', '--since', id).stdout, /quantity: 7/);
  const diff = run('--review');
  assert.equal(diff.status, 0, diff.stderr);
  assert.match(diff.stdout, /quantity: 7/);
  assert.doesNotMatch(diff.stdout, /const unrelated/);
  save(page, 'function refresh() {}\nfunction refresh() {}');
  const stale = run('--debug');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /请按起始行区分/);
  assert.equal(stale.stdout, '');
  const failure = run('--fix');
  assert.equal(failure.status, 1);
  assert.match(failure.stdout, /ℹ fail 1[\s\S]+function shelfStock/);
  save(page, 'function refresh() {}');
  save(file, original.replace('shelf results', 'renamed'));
  assert.match(run('--dev').stderr, /命中 0 处/);
});

test('unavailable log directory still runs a command exactly once and preserves failures', t => {
  const dir = mkdtempSync(join(tmpdir(), 'senche-once-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bad = join(dir, 'not-a-directory');
  writeFileSync(bad, '');
  const result = spawnSync(process.execPath, ['scripts/context.ts', 'run', process.execPath, '-e',
    "require('node:fs').appendFileSync(process.argv[1], 'x'); console.error('Error: marker'); process.exitCode=7", bad],
  { cwd, encoding: 'utf8', env: { ...process.env, TMPDIR: bad, TEMP: bad, TMP: bad } });
  assert.equal(result.status, 7);
  assert.equal(readFileSync(bad, 'utf8'), 'x');
  assert.match(result.stdout, /Error: marker[\s\S]+退出码 7/);
  assert.match(result.stderr, /不保存日志/);
});
