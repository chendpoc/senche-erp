import type { User, WarehouseState } from './types.ts';
const { text, key, numberPrefixes } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { admin, current, row, log, canTakeDuty, hasSensitiveGrant } = require('./access.ts') as import('./access.ts').Access;
const { snapshot } = require('./views.ts') as import('./views.ts').Views;
const { resolveWarehouseCode } = require('./inventory.ts') as import('./inventory.ts').Inventory;

function setPresentationMode(state: WarehouseState, enabled: unknown) {
  admin(state);
  assert(typeof enabled === 'boolean', '演示模式设置无效');
  if ((state.presentationMode === true) === enabled) return;
  state.presentationMode = enabled;
  log(state, null, '修改演示模式', enabled ? '开启演示模式' : '关闭演示模式');
}
function setSensitiveLock(state: WarehouseState, locked: unknown, previous: unknown) {
  admin(state);
  assert(typeof locked === 'boolean' && typeof previous === 'boolean', '保密开关值无效');
  assert(locked || hasSensitiveGrant(current(state)), '恢复查看需要原有的敏感查看授权');
  const currentLock = Boolean(state.sensitiveLocked);
  if (currentLock === locked) return;
  assert(currentLock === previous, '保密设置已变化，请刷新');
  state.sensitiveLocked = locked;
  const before = currentLock ? '暂停查看' : '按原授权查看';
  const after = locked ? '暂停查看' : '按原授权查看';
  log(state, null, '修改保密设置', before + ' → ' + after);
  Object.assign(state.logs[0], { objectKind: 'settings', objectId: 'sensitive-lock', objectName: '保密资料',
    changes: [{ field: '保密资料查看', before, after }] });
}
function setNumberPrefix(state: WarehouseState, kind: string, previous: unknown, value: unknown) {
  admin(state);
  assert(['type', 'sample'].includes(kind), '请选择编号类型');
  assert(typeof value === 'string' && /^[A-Z][A-Z0-9]{0,11}$/.test(value), '请输入 1–12 位大写字母或数字，以字母开头');
  const prefixes = numberPrefixes(state);
  assert(previous === prefixes[kind as 'type' | 'sample'] || value === prefixes[kind as 'type' | 'sample'], '编号前缀已变更，请刷新后重试');
  if (value !== prefixes[kind as 'type' | 'sample']) {
    const field = kind === 'sample' ? '寄样编号前缀' : '规格合集编号前缀';
    state.numberPrefixes = { ...prefixes, [kind]: value };
    log(state, null, '修改编号规则', field + ' ' + (previous as string) + ' → ' + value);
    Object.assign(state.logs[0], {objectKind: 'settings', objectId: 'number-' + kind, objectName: field,
      changes: [{ field, before: previous, after: value }]});
  }
}
function addUser(state: WarehouseState, fields: Record<string, unknown>) {
  admin(state); assert(text(fields.name) && (['buyer', 'internalBuyer', 'admin'] as unknown[]).includes(fields.role), '请填写姓名和有效角色'); const user: User = { id: key(state, 'user'), name: text(fields.name), role: fields.role as User['role'], department: text(fields.department), active: true }; state.users.push(user); log(state, null, '新增人员', `${user.name} ${user.role}`); return user;
}
function handoverUser(state: WarehouseState, sourceId: string, targetId: string) {
  admin(state); const source = state.users.find((user) => user.id === sourceId && user.active); const target = state.users.find((user) => user.id === targetId && user.active); assert(source && target && sourceId !== targetId && sourceId !== current(state).id, '请选择有效人员，不能停用当前身份'); assert(source.role !== 'admin' || state.users.filter((user) => user.active && user.role === 'admin').length > 1, '不能停用最后管理员'); assert(state.samples.filter(value => value.ownerId === sourceId).every(value => canTakeDuty(target, value)) &&
      state.exceptions.filter(exception => exception.status === 'open' && exception.assigneeId === sourceId).every(exception =>
        canTakeDuty(target, state.samples.find(value => value.id === exception.sampleId))), '接手人无权查看待交接事项');
  state.samples.filter((value) => value.ownerId === sourceId).forEach((value) => { value.ownerId = targetId; }); state.exceptions.filter((exception) => exception.status === 'open' && exception.assigneeId === sourceId).forEach((exception) => { exception.assigneeId = targetId; }); source.active = false; delete source.sampleExport; log(state, null, '人员停用并交接', `${source.name} → ${target.name}`); return snapshot(state);
}
function recordCameraScan(state: WarehouseState, kind: string, objectId: string, memberId: string, requestId: unknown) {
  const user = current(state);
  assert(user.id === memberId, '当前成员已变化，请重新扫码');
  assert(typeof requestId === 'string' && /^scan-[a-z0-9-]{8,70}$/.test(requestId), '扫码操作编号无效');
  const idKey = ({ sample: 'sampleId', unit: 'unitId', type: 'typeId', shelf: 'shelfId' } as Record<string, string>)[kind];
  const resolved = typeof objectId === 'string' && idKey && resolveWarehouseCode(state, objectId) as Record<string, unknown> | null | false;
  assert(resolved && resolved.kind === kind && resolved[idKey] === objectId, '此扫码对象不可查看');
  const previous = state.logs.find((event) => event.actorId === user.id && event.scanRequestId === requestId);
  if (previous) {
    assert(previous.objectKind === kind && previous.objectId === objectId, '扫码操作编号已用于其他对象');
    return;
  }
  const sample = resolved.sampleId ? row(state, resolved.sampleId as string) : null;
  const objectName = kind === 'shelf' ? state.shelves.find((shelf) => shelf.id === objectId)!.name
    : kind === 'type' ? (resolved.type as { name: string }).name : sample!.name;
  log(state, sample, '扫码查询', '相机识别', null, { objectKind: kind, objectId, objectName, scanRequestId: requestId });
}
function logScan(state: WarehouseState, id: string) { const value = row(state, id); log(state, value, '扫码查询', '打开档案'); }

const commands = { setPresentationMode, setSensitiveLock, setNumberPrefix, addUser, handoverUser, recordCameraScan, logScan };
export type AdminCommands = typeof commands;
module.exports = commands;
