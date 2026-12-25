import { resolveScenario, scenario, taskTests } from './context-scenarios.ts';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { extract, parseSource, printSnapshot, workspaceFiles } from './context-read.ts';
import { checkPath, trace, type Evidence } from './context-trace.ts';

function excerpts(item: Evidence, ranges: number[][]) {
  const text = typeof item.source === 'string' ? item.source : item.source.text;
  const rows = text.split('\n');
  const numbers = new Set<number>();
  for (const [start, end] of ranges)
    for (let i = Math.max(1, start); i <= Math.min(rows.length, end); i++) numbers.add(i);
  return [item.file, ...[...numbers].sort((a, b) => a - b).map(n => n + ' ' + rows[n - 1])].join('\n');
}

function pageTests(item: Evidence, helpers: boolean) {
  const tree = item.source;
  if (typeof tree === 'string') throw new Error('页面测试必须是 TypeScript 文件');
  const names = new Set(helpers ? ['receiptPage', 'pickShelf', 'flower', 'tapRow', 'confirm', 'fieldEvent'] : []);
  const ranges: number[][] = [];
  const line = (pos: number) => tree.getLineAndCharacterOfPosition(pos).line + 1;
  for (const statement of tree.statements) {
    const name = ts.isFunctionDeclaration(statement) ? statement.name :
      ts.isVariableStatement(statement) ? statement.declarationList.declarations[0]?.name : undefined;
    const start = line(statement.getStart(tree));
    if (item.lines.includes(start) || (name && names.delete(name.getText(tree))))
      ranges.push([start, line(statement.end)]);
  }
  if (names.size) throw new Error('待核验 测试辅助定义缺失 ' + [...names].join(','));
  return excerpts(item, ranges);
}

const receiptDebugFiles = {
  request: 'apps/miniprogram/services/server-api.ts',
  idempotency: 'packages/database/src/shared-sql/119_upload_attempts.sql',
  receipts: 'packages/database/src/sql/052_receipt_commands.sql',
};

function debugEvidence(get: (name: string) => Evidence) {
  const paths = new Set(workspaceFiles());
  function select(file: string, patterns: [string, number][]) {
    checkPath(file, paths);
    const source = file.endsWith('.sql') ? readFileSync(file, 'utf8') : parseSource(file).text;
    const rows = source.split('\n');
    const ranges = patterns.map(([fragment, length]) => {
      const hits = rows.flatMap((row, i) => row.includes(fragment) ? [i + 1] : []);
      if (hits.length !== 1) throw new Error('待核验 ' + file + ' ' + fragment + ' 命中 ' + hits.length + ' 处');
      return [hits[0], hits[0] + length - 1];
    });
    return excerpts({ file, source, lines: [] }, ranges);
  }
  const cloud = get('云函数');
  const service = get('共享服务');
  const sql = get('身份校验');
  const tests = get('共享服务测试');
  return [
    select(receiptDebugFiles.request, [
      ['function resetPending()', 8], ['function openGate(', 14], ["'inbound/receipts' && method === 'POST'", 1],
      ["'inbound/confirm' && method === 'POST'", 1], ['error.status === 401 && options.auth', 2],
    ]),
    excerpts(cloud, [[cloud.lines[0], cloud.lines[0] + 1]]),
    select(service.file, [['function supportsSharedMiniStage(', 4], ["=> sharedRpc('senche_native_material_v1'", 7],
      ["event.action === 'inbound.receipts'", 18]]),
    excerpts(sql, [[sql.lines[0] - 3, sql.lines[0] + 6]]),
    select(receiptDebugFiles.idempotency, [
      ['SELECT encode(sha256(', 1], ['SELECT * INTO prior FROM sys_idempotency_key', 9], ['INSERT INTO sys_idempotency_key', 2],
    ]),
    select(receiptDebugFiles.receipts, [['INSERT INTO biz_receipt_batch', 2]]),
    excerpts(tests, tests.lines.map(n => [n, n + 17])),
  ];
}

function receipt(query: string, kind: string) {
  const evidence = new Map<string, Evidence>();
  const index = trace(query, evidence, kind === '--fix');
  if (!index.length) throw new Error('未命中，请使用 topic 或 trace 核实业务范围。');
  if (process.exitCode) throw new Error(index.filter(row => row.startsWith('待核验')).join('\n'));
  function get(name: string) {
    const item = evidence.get(name);
    if (!item) throw new Error('待核验 缺少 ' + name);
    return item;
  }
  const page = get('页面');
  const test = get('页面测试');
  const output: string[] = [];
  if (kind !== '--review') {
    const ranges = (item: Evidence, names: string[]) => names.map(name => {
      if (typeof item.source === 'string') throw new Error('无法定位 ' + item.file);
      const { start, end } = extract(item.source, name);
      return [start, end];
    });
    output.push(excerpts(page, ranges(page, kind !== '--debug' ? ['receiveAndStock', 'retryStock'] :
      ['onAdmissionLost', 'receiveAndStock', 'retryStock', 'resumeBatch'])));
    if (kind === '--debug') {
      const client = get('客户端');
      output.push(excerpts(client, ranges(client, ['registerReceipts', 'confirmReceipts'])), ...debugEvidence(get));
    }
    output.push(pageTests(test, kind === '--dev'));
  }
  return {
    lines: kind === '--fix' ? index : index.slice(0, index.findIndex(row => row.startsWith('SQL 文本'))),
    files: [...evidence.values()].map(item => item.file).concat(Object.values(receiptDebugFiles)), body: output,
  };
}

export function task(query: string, kind: string, all: boolean, option?: string, id?: string) {
  const item = scenario(query);
  const { lines, files, body } = item ? resolveScenario(item, kind) : receipt(query, kind);
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 32 << 20 }).trimEnd();
  checkPath('.nvmrc', new Set(workspaceFiles()));
  const rows = git('status', '-sb').split('\n');
  const status = (all || rows.length <= 32) ? rows.join('\n') :
    [...rows.slice(0, 32), '另有 ' + (rows.length - 32) + ' 条状态，追加 --all 展开'].join('\n');
  const output = [
    status, 'Node ' + process.version + ' · .nvmrc ' + readFileSync('.nvmrc', 'utf8').trim(),
    ...lines, kind === '--fix' ? '复测 node scripts/context.ts task ' + query + ' --fix' :
      '验证 node scripts/context.ts run node --import ./tests/helpers/mini-module-resolver.ts --test ' + taskTests(query).join(' '),
    ...body,
  ];
  if (kind === '--review')
    output.push('索引文件差异（其他文件和未跟踪项另查）', git('diff', '--no-ext-diff', '--no-textconv', '-U2', 'HEAD', '--', ...files));
  const limit = kind === '--dev' ? 12000 : 19000;
  const text = output.join('\n');
  const shown = all || text.length <= limit ? text : text.slice(0, limit) + '\n已截断，追加 --all 展开。';
  if (option && !all && (text.length > limit || rows.length > 32)) throw new Error('跟踪需完整内容，请追加 --all。');
  if (option) printSnapshot(query + ' ' + kind, ['task', query, kind, String(all)], shown, id);
  else console.log(shown);
}
