import { pathToFileURL } from 'node:url';
import { withDemoSession, type WarehouseDoc } from './demo/postgres.mts';
export { checkTarget, type WarehouseDoc } from './demo/postgres.mts';

type Permission = 'grant' | 'revoke';
type Member = { id: string; name: string; active: boolean; role: string; sampleExport?: boolean };

export function planPermission(doc: WarehouseDoc, memberId: string, action: Permission, reference: string) {
  if (doc._id !== 'demo-20261123' || !Number.isSafeInteger(doc.revision) || doc.revision < 1 ||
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
  return { payload, revision: doc.revision + 1 };
}

function permissionEffective(latest: WarehouseDoc, memberId: string, action: Permission, reference: string) {
  const { state } = JSON.parse(latest.payload);
  return state.logs.some((log: { approvalRef?: string; objectId?: string }) =>
    log.approvalRef === reference && log.objectId === memberId) && planPermission(latest, memberId, action, reference) === null;
}
export function verifyPermission(latest: WarehouseDoc, expected: number, memberId: string, action: Permission, reference: string) {
  return latest.revision >= expected && permissionEffective(latest, memberId, action, reference);
}
async function main() {
  const [action, memberId, reference, apply, expected, ...rest] = process.argv.slice(2);
  if (rest.length || !['grant', 'revoke'].includes(action) || !memberId || !reference ||
      (apply !== undefined && (apply !== '--apply' || !/^[1-9]\d*$/.test(expected || '')))) {
    throw new Error('用法：grant|revoke <成员ID> <负责人授权单号> [--apply <预览的revision>]');
  }
  await withDemoSession(async session => {
    const before = await session.exportAccess(memberId);
    if(action==='grant'&&!before.eligible)throw new Error('目标成员角色没有台账导出权限');
    const doc = await session.read();
    const next = planPermission(doc, memberId, action as Permission, reference);
    if (!next && before.effective !== (action==='grant')) throw new Error('审批记录与 RBAC 权限不一致');
    if (!next || !apply) {
      console.log(JSON.stringify({ result: next ? 'preview' : 'already-effective', memberId, action, revision: doc.revision }));
      return;
    }
    if (Number(expected) !== doc.revision) throw new Error('仓库版本已变，请重新预览');
    await session.commit(doc, next.payload);
    const authorized = await session.exportAccess(memberId);
    if(authorized.effective!==(action==='grant'))throw new Error('RBAC 实际授权尚未确认');
    const latest = await session.read();
    if (!permissionEffective(latest, memberId, action as Permission, reference)) throw new Error('回读未确认授权已生效，请重新预览');
    console.log(JSON.stringify({ result: 'verified', memberId, action, revision: latest.revision }));
  });
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); } catch {
    console.error('导出授权操作未确认，请核对参数、专用 PostgreSQL 目标及预览修订号');
    process.exitCode = 1;
  }
}
