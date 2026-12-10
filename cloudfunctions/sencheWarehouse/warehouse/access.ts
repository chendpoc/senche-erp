import type { ObjectFields, ReadPrincipal, Sample, User, WarehouseState, WarehouseType } from './types.ts';
const { now, sheetName } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;

// A SQL-authorized read can contain a partial roster and a custom role whose
// permitted samples are neither all warehouse rows nor only its own submissions.
const readGrants = new WeakMap<User, { samples: Set<string>; update: boolean }>();
function bindReadPrincipal(state: WarehouseState, member: User, principal: ReadPrincipal) {
  const roles = principal.roleIds;
  member.role = roles.includes('super_admin') || roles.includes('warehouse_manager')
    ? 'admin' : roles.includes('internal_buyer') ? 'internalBuyer' : 'buyer';
  readGrants.set(member, { samples: new Set(principal.scopeIds ?? state.samples.map(sample => sample.id)),
    update: principal.permissions.includes('sample:record:update') });
}
function current(state: WarehouseState) { const user = state.users.find((value) => value.id === state.userId); assert(user && user.active, '当前身份已停用'); return user; }
function admin(state: WarehouseState) { assert(current(state).role === 'admin', '仅管理员可操作'); }
function canReadSample(sample: Sample | null | undefined, viewer: User | null | undefined) {
  if (!sample || !viewer?.active) return false;
  const scoped = readGrants.get(viewer)?.samples;
  if (scoped) return scoped.has(sample.id) && (viewer.role === 'admin' || !sample.deleted);
  if (viewer.role === 'admin') return true;
  return !sample.deleted && (viewer.role === 'internalBuyer' || sample.submitterId === viewer.id);
}
function scopedReadState(state: WarehouseState): WarehouseState {
  const viewer = current(state);
  if (viewer.role === 'admin') return state;
  const samples = state.samples.filter(sample => canReadSample(sample, viewer));
  const visible = new Set(samples.map(sample => sample.id));
  const belongs = (row: { sampleId?: string }) => visible.has(row.sampleId || '');
  return { ...state, samples, units: state.units.filter(belongs), receipts: state.receipts.filter(belongs),
    arrivals: (state.arrivals || []).filter(belongs), exceptions: state.exceptions.filter(exception =>
      belongs(exception) || (viewer.role === 'internalBuyer' && !exception.sampleId && exception.assigneeId === viewer.id)) };
}
function row(state: WarehouseState, id: string) { const value = state.samples.find((record) => record.id === id); assert(value && canReadSample(value, current(state)), '样品不存在或不可访问'); return value; }
function editable(state: WarehouseState, value: Sample) { assert(own(state, value), '无样品操作权限'); }
function log(state: WarehouseState, sample: Sample | null, action: string, detail: string, parcelId?: string | null, objectFields?: ObjectFields) {
  const user = current(state);
  state.logSequence += 1;
  const event = {
    id: `log-${state.logSequence}`, sampleId: sample?.id || '', sampleName: sample?.name || '',
    sampleCode: sample?.code || '', parcelId: parcelId || sample?.parcelId || '',
    actorId: user.id, actor: user.name, actorRole: user.role, action, detail, time: now(), ...objectFields,
  };
  state.logs.unshift(event);
  return event;
}
function received(state: WarehouseState, value: Sample) { return state.receipts.filter((receipt) => receipt.sampleId === value.id).reduce((total, receipt) => total + Number(receipt.quantity), 0); }
function remaining(state: WarehouseState, value: Sample) { return value.settled ? 0 : Math.max(0, value.quantity - received(state, value)); }
function own(state: WarehouseState, value: Sample) { return current(state).role === 'admin' || (!value.handoverPending && value.ownerId === current(state).id && value.submitterId === current(state).id); }
function canShip(state: WarehouseState, sample: Sample) {
  const user = current(state);
  if (sample.status !== 'pending') return false;
  if (user.role === 'admin') return true;
  return !sample.deleted && !sample.handoverPending && sample.ownerId === user.id &&
    (sample.submitterId === user.id || user.role === 'internalBuyer');
}
function canTakeDuty(user: User | undefined, sample?: Sample | null) {
  return user?.active && (user.role === 'admin' || user.role === 'internalBuyer' || (sample && canReadSample(sample, user)));
}
// 共享依据只认档案上明确写出的可见范围：历史档案缺 visibility 时不得默认公开
function typeShared(state: WarehouseState, type: WarehouseType | null | undefined, user?: User) {
  if (!type) return false;
  const viewer = user || current(state);
  if (viewer.role === 'admin') return true;
  if (type.ownerId === viewer.id) return true;
  return viewer.role === 'internalBuyer' && type.visibility === 'public';
}
// 查阅资格在共享依据之外，还包括本人既有寄样所属的档案：历史归属与扫码照常，但不因此获得新选资格
function typeVisible(state: WarehouseState, type: WarehouseType | null | undefined, user?: User) {
  if (typeShared(state, type, user)) return true;
  if (!type) return false;
  const viewer = user || current(state);
  return state.samples.some((value) => value.typeId === type.id && canReadSample(value, viewer) && value.submitterId === viewer.id);
}
// 归档只关掉「新寄样选用」：原寄样、扫码与库存归属继续按原档案办理
function typeSelectable(state: WarehouseState, type: WarehouseType, user?: User) { return typeShared(state, type, user) && !type.archived; }
// 档案分类优先取档案自存的分类；历史档案只由有权查阅的在办寄样推导，归档寄样不贡献档案资料
function typeCategory(state: WarehouseState, type: WarehouseType, user?: User) {
  if (Array.isArray(type.category) && type.category.length) return type.category.join(' / ');
  const viewer = user || current(state);
  const counts = new Map<string, number>();
  for (const sample of state.samples) {
    if (sample.typeId !== type.id || sample.deleted) continue;
    // 无权查阅他人寄样的成员不能借分类推导看到其资料
    if (!canReadSample(sample, viewer)) continue;
    if (Array.isArray(sample.category) && sample.category.length) {
      const label = sample.category.join(' / ');
      counts.set(label, (counts.get(label) || 0) + 1);
    }
  }
  const ranked = [...counts.entries()].sort((a, b) => (b[1] - a[1]) || (a[0] < b[0] ? -1 : 1));
  return ranked.length ? ranked[0][0] : '';
}
const hasSensitiveGrant = (user: User | undefined) => user?.active === true && user.role === 'admin' && user.sensitiveView === true;
function mayViewSensitive(state: WarehouseState, user: User | undefined) {
  return !state.sensitiveLocked && hasSensitiveGrant(user);
}
function presentedUser(state: WarehouseState, user: User) {
  return user.sensitiveView === true && !mayViewSensitive(state, user) ? { ...user, sensitiveView: false } : user;
}
function stripSensitiveResult<Value>(value: Value): Value {
  if (Array.isArray(value)) return value.filter(item => (item as { sensitive?: unknown })?.sensitive !== true).map(stripSensitiveResult) as Value;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, field]) => !['cost', 'contact'].includes(key) && !(key === 'sheet' && (field as { visibility?: unknown })?.visibility !== 'public'))
    .map(([key, field]) => [key, ['sensitiveView', 'sensitiveVisible'].includes(key) ? false : stripSensitiveResult(field)])) as Value;
}
// 档案标识与带档案编号前缀的单件编号按同一查阅资格脱敏：读出口（寄样视图、货架扫码）共用这一处规则
function batchTypeReadable(state: WarehouseState, sample: Sample, viewer: User) {
  return canReadSample(sample, viewer) && (sample.submitterId === viewer.id || typeShared(state, state.types.find(type => type.id === sample.typeId), viewer));
}
function changeSheet(sample: Sample, change: unknown, reviewer: boolean) {
  if (change === undefined) return;
  assert(change && typeof change === 'object', '信息表操作无效');
  const update = change as Record<string, unknown>;
  const previous = sample.sheet;
  assert(!previous || previous.visibility === 'public' || reviewer, '已有保密信息表，请由管理员维护');
  if (update.op === 'remove') { delete sample.sheet; return; }
  assert((['admin', 'public'] as unknown[]).includes(update.visibility), '请选择信息表可见范围');
  assert(reviewer || update.visibility === 'admin', '公开信息表须经管理员核对');
  if (update.op === 'visibility') {
    assert(reviewer && previous, '仅管理员可修改现有信息表可见范围');
    sample.sheet = { ...previous, visibility: update.visibility as 'admin' | 'public' };
    return;
  }
  assert(update.op === 'replace' && sheetName(update.name) && typeof update.fileId === 'string' && update.fileId, '信息表文件无效');
  sample.sheet = { name: update.name as string, fileId: update.fileId, visibility: update.visibility as 'admin' | 'public' };
}

const access = { readGrants, bindReadPrincipal, current, admin, canReadSample, scopedReadState, row, editable, log,
  received, remaining, own, canShip, canTakeDuty, typeShared, typeVisible, typeSelectable, typeCategory,
  hasSensitiveGrant, mayViewSensitive, presentedUser, stripSensitiveResult, batchTypeReadable, changeSheet };
export type Access = typeof access;
module.exports = access;
