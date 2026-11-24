import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const args = ['--appid', approved.appId, '--env', approved.envId, '--collection-name', approved.collection];
type WarehouseDoc = { _id: string; revision: number; payload: string };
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
  if (enabled && (member.active !== true || member.role !== 'admin' ||
      Object.values(data.members).filter(id => id === memberId).length !== 1)) {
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

function call(tool: string, flags: string[]) {
  const raw = execFileSync('wechatide', ['-c', 'Codex', tool, ...args, ...flags], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const result = JSON.parse(raw.slice(raw.indexOf('{')));
  if (!result.ok || !result.result?.success) throw new Error('云数据库命令未确认成功，请回读复核');
  return result.result;
}
function read(): WarehouseDoc {
  const result = call('cloud_db_read_doc', ['--query', JSON.stringify({ _id: target.document }),
    '--projection', JSON.stringify({ _id: 1, revision: 1, payload: 1 }), '--limit', '1']);
  if (result.data?.length !== 1) throw new Error('演示仓文档不存在或无法读取');
  return result.data[0];
}
function main() {
  const [action, memberId, reference, apply, expected, ...rest] = process.argv.slice(2);
  if (rest.length || !['grant', 'revoke'].includes(action) || !memberId || !reference ||
      (apply !== undefined && (apply !== '--apply' || !/^[1-9]\d*$/.test(expected || '')))) {
    throw new Error('用法：grant|revoke <成员ID> <负责人授权单号> [--apply <预览的revision>]');
  }
  checkTarget(target);
  const doc = read();
  const next = planPermission(doc, memberId, action as Permission, reference);
  if (!next || !apply) {
    console.log(JSON.stringify({ result: next ? 'preview' : 'already-effective', memberId, action, revision: doc.revision }));
    return;
  }
  if (Number(expected) !== doc.revision) throw new Error('仓库版本已变，请重新预览');
  const dir = mkdtempSync(join(tmpdir(), 'senche-permission-'));
  try {
    const file = join(dir, 'update.json');
    writeFileSync(file, JSON.stringify({ $set: next }), { mode: 0o600 });
    call('cloud_db_write_doc', ['--action', 'update', '--query', JSON.stringify({ _id: target.document, revision: doc.revision }), '--update-file', file]);
    const latest = read();
    const payload = JSON.parse(latest.payload);
    const audit = payload.state.logs.some((log: { approvalRef?: string; objectId?: string }) => log.approvalRef === reference && log.objectId === memberId);
    if (latest.revision < next.revision || !audit || planPermission(latest, memberId, action as Permission, reference) !== null) {
      throw new Error('回读未确认授权已生效，请重新预览');
    }
    console.log(JSON.stringify({ result: 'verified', memberId, action, revision: latest.revision }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { main(); } catch (error) {
    // A child process error can contain a cloud response. Keep the warehouse payload private.
    console.error(error instanceof Error && !(error instanceof SyntaxError) && !('status' in error) ? error.message : '云数据库操作失败，请检查权限并回读');
    process.exitCode = 1;
  }
}
