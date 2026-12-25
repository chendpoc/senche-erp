import { once } from 'node:events';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createReadStream, closeSync, mkdtempSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';

const [mode, ...args] = process.argv.slice(2);
const all = args.includes('--all');
const [key, ...paths] = args.filter(arg => arg !== '--all');
const git = (...argv: string[]) => execFileSync('git', argv, { encoding: 'utf8', maxBuffer: 32 << 20 });

function display(rows: string[]) {
  if (!rows.length) {
    console.error('未命中，请换关键词或扩大路径范围。');
    process.exitCode = 1;
    return;
  }
  const shown = all ? rows : rows.slice(0, 12);
  console.log(shown.join('\n'));
  if (shown.length < rows.length) console.log(`另有 ${rows.length - shown.length} 行，追加 --all 展开。`);
}

function grep(...argv: string[]) {
  const result = spawnSync('git', ['-c', 'grep.column=false', 'grep', '--untracked', '--no-color', '-nIF', ...argv],
    { encoding: 'utf8', maxBuffer: 32 << 20 });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1) throw new Error(result.stderr || 'git grep failed');
  return result.stdout.trimEnd().split('\n').filter(Boolean);
}

function topic() {
  if (/^[a-z]+-\d{3}$/i.test(key)) {
    const id = key.toLowerCase();
    return display(grep('-i', '-e', '### ' + id + ' ', '-e', '#' + id + ')', '--',
      'docs/web-admin/PRD.md', 'docs/web-admin/modules', 'docs/web-admin/PLAN.md', 'docs/web-admin/acceptance.md'));
  }
  const index = readFileSync('docs/architecture.md', 'utf8').split('\n');
  const rows = index.filter(line => line.startsWith('| ') && !line.startsWith('| 修改目标'));
  const terms = key.split(/\s+/);
  display(rows.filter(line => terms.every(term => line.toLowerCase().includes(term.toLowerCase()))));
}

function search() {
  const roots = paths.length ? paths : ['apps', 'packages', 'cloudfunctions', 'tests'];
  const exclude = ['miniprogram_npm', 'dist', 'node_modules', 'coverage', 'demos'].map(dir => ':!**/' + dir + '/**');
  const hits = grep('-w', '-e', key, '--', ...roots, ...exclude,
    ':!**/*lock.yaml', ':!**/package-lock.json', ':!docs/archive/**');
  if (all) return display(hits);
  const groups = new Map<string, { lines: string[]; sample: string }>();
  for (const hit of hits) {
    const [, file, line, code] = hit.match(/^(.*?):(\d+):(.*)$/)!;
    const group = groups.get(file) ?? { lines: [], sample: code.trim() };
    group.lines.push(line);
    if (code.includes('function ' + key + '(')) group.sample = code.trim();
    groups.set(file, group);
  }
  const rows = [...groups].map(([file, { lines, sample }]) => {
    const at = Math.max(0, sample.indexOf(key) - 48);
    return file + ':' + lines.slice(0, 8).join(',') + (lines.length > 8 ? ',…' : '') + ' ' +
      (at ? '…' : '') + sample.slice(at, at + 112) + (sample.length > at + 112 ? '…' : '');
  });
  display(rows);
}

function diff() {
  const scope = args.filter(arg => arg !== '--all');
  const stats = git('diff', '--numstat', 'HEAD', '--', ...scope).trimEnd();
  const extra = git('ls-files', '--others', '--exclude-standard', '--', ...scope).trimEnd();
  const rows = [stats, extra && extra.split('\n').map(file => '?? ' + file).join('\n')].filter(Boolean);
  if (rows.length) {
    const files = rows.join('\n').split('\n');
    console.log(`本地差异 ${files.length} 项（新增行、删除行、路径，?? 未跟踪）`);
    if (all || files.length <= 30) console.log(rows.join('\n'));
    else display(files);
  } else console.log('无本地差异。');
  console.log('整个工作区的建议检查（相对 HEAD）');
  execFileSync(process.execPath, ['scripts/test-affected.ts', 'all', '--plan'],
    { env: { ...process.env, PR_BASE: 'HEAD' }, stdio: 'inherit' });
}

async function run(command: string[], failureFile?: string) {
  let log: { path: string; fd: number } | undefined;
  try {
    const path = join(mkdtempSync(join(tmpdir(), 'senche-')), 'output.log');
    log = { path, fd: openSync(path, 'wx', 0o600) };
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || !['EACCES', 'EPERM', 'EROFS', 'ENOENT', 'ENOTDIR'].includes(String(error.code))) throw error;
    console.error('临时目录不可用，仅输出摘要，不保存日志。');
  }
  let matched = false;
  const stats: string[] = [];
  const tail: string[] = [];
  const errors: string[] = [];
  function collect(raw: string) {
    const line = stripVTControlCharacters(raw).trim().slice(0, 240);
    if (!line) return;
    if (/^(?:ℹ|#) (tests|pass|fail|skipped|cancelled|todo|duration_ms)\s/.test(line)) {
      stats.push(line);
      if (stats.length > 7) stats.shift();
    }
    if (/^(✖|not ok|FAIL\b|at .*?\.[cm]?[jt]s:\d+|test at )|error TS\d+|\b\w*Error:/.test(line)) {
      if (failureFile && raw.includes(failureFile)) matched = true;
      if (errors.length < 8 && !errors.includes(line)) errors.push(line);
    }
    tail.push(line);
    if (tail.length > 8) tail.shift();
  }
  // Choose the sink before launching the command. A failure must never rerun it.
  let result;
  if (log) {
    const { fd, path } = log;
    console.log('日志 ' + path);
    try {
      result = spawnSync(command[0], command.slice(1), { stdio: ['inherit', fd, fd] });
    } finally {
      closeSync(fd);
    }
    if (result.error) throw result.error;
    for await (const raw of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) collect(raw);
  } else {
    const child = spawn(command[0], command.slice(1), { stdio: ['inherit', 'pipe', 'pipe'] });
    for (const input of [child.stdout, child.stderr]) createInterface({ input, crlfDelay: Infinity }).on('line', collect);
    const [status, signal] = await once(child, 'close');
    result = { status, signal };
  }
  const summary = result.status === 0 ? (stats.length ? stats : tail.slice(-2)) : [...errors, ...stats, ...tail];
  for (const line of new Set(summary)) console.log(line);
  console.log(result.signal ? '信号 ' + result.signal : '退出码 ' + result.status);
  if (result.signal) process.kill(process.pid, result.signal);
  return { status: result.status ?? 1, matched };
}

if (mode === 'run' && args.length) process.exitCode = (await run(args)).status;
else if (mode === 'task') {
  const [kind, option, id] = paths;
  const fix = kind === '--fix';
  const { taskTests } = await import('../tools/quality/context-scenarios.ts');
  const tests = taskTests(key);
  const valid = fix ? paths.length === 1 && tests.length > 0 :
    ['--dev', '--debug', '--review'].includes(kind) &&
      (paths.length === 1 || (paths.length === 2 && option === '--track') ||
        (paths.length === 3 && option === '--since' && /^[a-zA-Z0-9]{6}$/.test(id)));
  if (!key || !valid) {
    console.error('task 审核|库存|权限|台账|签收重试|入库重试 --fix 或 --dev|--debug|--review [--track | --since 标识] [--all]');
    process.exitCode = 2;
  } else {
    const result = fix && await run([process.execPath, '--import', './tests/helpers/mini-module-resolver.ts',
      '--test', ...tests], tests[0]);
    if (!result || (result.status && result.matched)) {
      try {
        const { task } = await import('../tools/quality/context-task.ts');
        task(key, kind, all, option, id);
      } catch (error) {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
      }
    }
    if (result) process.exitCode = result.status;
  }
}
else if (mode === 'read' || (mode === 'trace' && key && !paths.length)) {
  try {
    if (mode === 'trace') {
      const { trace } = await import('../tools/quality/context-trace.ts');
      const { scenario, resolveScenario } = await import('../tools/quality/context-scenarios.ts');
      const item = scenario(key);
      display(item ? resolveScenario(item, 'trace').lines : trace(key));
    } else {
      const { readFunction } = await import('../tools/quality/context-read.ts');
      readFunction(args);
    }
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : cause);
    process.exitCode = 1;
  }
} else if (mode === 'diff') diff();
else if (mode === 'topic' && key && !paths.length) topic();
else if ((mode === 'symbol' || mode === 'error') && key) search();
else {
  console.error('node scripts/context.ts read 文件 函数名[:行] [--track | --since 标识] | task 业务名 --dev|--debug|--review|--fix | trace 业务名 | topic "关键词" | symbol 名称 [路径…] | error 错误码 [路径…] | diff [路径…] | run 命令 [参数…]\n查询追加 --all 展开。');
  process.exitCode = 2;
}
