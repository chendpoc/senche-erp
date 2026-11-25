import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const target = JSON.parse(readFileSync(new URL('../config/demo-target.json', import.meta.url), 'utf8'));
const approved = {
  appId: 'wxdbd4937796c689f8', envId: 'cloud1-d1gwqdgc1e2160a77',
  functionName: 'sencheWarehouseDemo', collection: 'senche_demo_warehouse', document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};
export function checkTarget(config: Record<string, string>) {
  if (!config || Object.entries(approved).some(([key, value]) => config[key] !== value)) {
    throw new Error('仅支持已经核准的专用演示仓');
  }
}
export type WarehouseDoc = { _id: string; revision: number; payload: string; bootstrapOpenId?: string; bootstrapName?: string };
type Permission = 'grant' | 'revoke';
type Member = { id: string; name: string; active: boolean; role: string; sampleExport?: boolean };

export function planPermission(doc: WarehouseDoc, memberId: string, action: Permission, reference: string) {
  if (doc._id !== target.document || !Number.isSafeInteger(doc.revision) || doc.revision < 1 ||
      !['grant', 'revoke'].includes(action) || !/^[a-zA-Z0-9_-]{1,96}$/.test(memberId) ||
      !/^[a-zA-Z0-9_-]{4,80}$/.test(reference)) throw new Error('无效的仓库、成员、操作或授权单号');
  const data = JSON.parse(doc.payload);
  const state = data.state;
  const matches = state.users.filter((entry: Member) => entry.id === memberId);
  if (matches.length !== 1) throw new Error('未找到唯一的目标成员');
  const member: Member = matches[0];
  const enabled = action === 'grant';
  const bindings = Object.entries(data.members).filter(([, id]) => id === memberId);
  if (enabled && (member.active !== true || member.role !== 'admin' ||
      bindings.length !== 1 || !/^[a-f0-9]{64}$/.test(bindings[0][0]))) {
    throw new Error('目标须为已单独绑定账号的在用管理员');
  }
  if (member.sampleExport !== undefined && typeof member.sampleExport !== 'boolean') throw new Error('原授权记录无效');
  const current = member.sampleExport === true;
  if (!Array.isArray(state.logs) || !Number.isSafeInteger(state.logSequence) || state.logSequence < 0) throw new Error('审计序号无效');
  const previous = state.logs.find((log: { approvalRef?: string }) => log.approvalRef === reference);
  if (previous && (previous.objectId !== memberId || previous.action !== (enabled ? '授予台账导出' : '撤销台账导出') || current !== enabled)) {
    throw new Error('授权单号已使用，请复核当前权限');
  }
  if (current === enabled) return null;
  if (enabled) member.sampleExport = true;
  else delete member.sampleExport;
  const time = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
  state.logs.unshift({
    id: `log-${++state.logSequence}`, actor: '仓库负责人授权（云开发运维）', actorId: 'cloud-operations',
    action: enabled ? '授予台账导出' : '撤销台账导出', objectKind: 'member', objectId: memberId,
    objectName: member.name, detail: '授权单 ' + reference, approvalRef: reference, time,
    changes: [{ field: '台账导出', before: current ? '开启' : '关闭', after: enabled ? '开启' : '关闭' }],
  });
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload) > 384 * 1024) throw new Error('变更后超出演示仓容量');
  return { payload, revision: doc.revision + 1 };
}

// tcb's documented --command accepts JSON only as an argument. Feed it via stdin to
// the npm CLI's Node entry point so the warehouse payload never appears in OS argv.
function execute(commandType: string, command: Record<string, unknown>) {
  const modules = execFileSync('npm', ['root', '-g'], { encoding: 'utf8' }).trim();
  const packageDir = join(modules, '@cloudbase', 'cli');
  const bin = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')).bin.tcb;
  const cli = join(packageDir, bin);
  const loadCommand = "const cli=process.argv[1];process.argv.push('--command',require('node:fs').readFileSync(0,'utf8'));require(cli)";
  const raw = execFileSync(process.execPath, ['-e', loadCommand, cli, '-e', approved.envId,
    'db', 'nosql', 'execute', '--json'], {
    input: JSON.stringify([{ TableName: approved.collection, CommandType: commandType, Command: JSON.stringify(command) }]),
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const parsed = JSON.parse(raw.slice(raw.indexOf('{')));
  if (!Array.isArray(parsed.data?.results) || parsed.data.results.length !== 1) throw new Error('云数据库未返回唯一的命令结果');
  return parsed.data.results[0];
}
export function readDemoWarehouse(): WarehouseDoc {
  const rows = execute('QUERY', { find: approved.collection, filter: { _id: approved.document },
    projection: { _id: 1, revision: 1, payload: 1, bootstrapOpenId: 1, bootstrapName: 1 }, limit: 1 });
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error('演示仓文档不存在或无法读取');
  const row = rows[0];
  return { _id: row._id, revision: Number(row.revision?.$numberInt ?? row.revision?.$numberLong ?? row.revision), payload: row.payload,
    bootstrapOpenId: row.bootstrapOpenId, bootstrapName: row.bootstrapName };
}

export function commitDemoWarehouse(revision: number, next: { payload: string; revision: number }) {
  execute('UPDATE', { update: approved.collection, updates: [{ q: { _id: approved.document, revision },
    u: revision === 0 ? { $set: next, $unset: { bootstrapOpenId: '', bootstrapName: '' } } : { $set: next }, multi: false, upsert: false }] });
}

export function verifyPermission(latest: WarehouseDoc, expected: number, memberId: string, action: Permission, reference: string) {
  const { state } = JSON.parse(latest.payload);
  return latest.revision >= expected && state.logs.some((log: { approvalRef?: string; objectId?: string }) =>
    log.approvalRef === reference && log.objectId === memberId) && planPermission(latest, memberId, action, reference) === null;
}
async function main() {
  const [action, memberId, reference, apply, expected, ...rest] = process.argv.slice(2);
  if (rest.length || !['grant', 'revoke'].includes(action) || !memberId || !reference ||
      (apply !== undefined && (apply !== '--apply' || !/^[1-9]\d*$/.test(expected || '')))) {
    throw new Error('用法：grant|revoke <成员ID> <负责人授权单号> [--apply <预览的revision>]');
  }
  checkTarget(target);
  const doc = readDemoWarehouse();
  const next = planPermission(doc, memberId, action as Permission, reference);
  if (!next || !apply) {
    console.log(JSON.stringify({ result: next ? 'preview' : 'already-effective', memberId, action, revision: doc.revision }));
    return;
  }
  if (Number(expected) !== doc.revision) throw new Error('仓库版本已变，请重新预览');
  commitDemoWarehouse(doc.revision, next);
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 250 * attempt));
    const latest = readDemoWarehouse();
    if (verifyPermission(latest, next.revision, memberId, action as Permission, reference)) {
      console.log(JSON.stringify({ result: 'verified', memberId, action, revision: latest.revision }));
      return;
    }
  }
  throw new Error('回读未确认授权已生效，请重新预览');
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); } catch (error) {
    // A child process error can contain a cloud response. Keep the warehouse payload private.
    console.error(error instanceof Error && !(error instanceof SyntaxError) && !('status' in error) ? error.message : '云数据库操作失败，请检查权限并回读');
    process.exitCode = 1;
  }
}
