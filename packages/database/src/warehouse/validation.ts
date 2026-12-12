import type { WarehouseState } from './types.ts';
const { int, text, STATUSES, unitLabels } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { readGrants } = require('./access.ts') as import('./access.ts').Access;
const { categoryCatalog } = require('./categories.ts') as import('./categories.ts').Categories;
const { validOnsiteWorkflow } = require('./onsite.ts') as import('./onsite.ts').Onsite;

function validateArrivals(state: WarehouseState) {
  const arrivals = state.arrivals || [];
  const seen = new Set<string>();
  for (const arrival of arrivals) {
    assert(!seen.has(arrival.id) && state.samples.some(item => item.id === arrival.sampleId)
      && state.parcels.some(item => item.id === arrival.parcelId), '后补批次引用无效');
    seen.add(arrival.id);
  }
  for (const unit of state.units) {
    if (!unit.arrivalId) {
      assert(['stored', 'consumed', 'returned', 'scrapped'].includes(unit.status)
        && state.shelves.some(item => item.id === unit.shelfId), '本地单件库位无效');
      continue;
    }
    assert(arrivals.some(item => item.id === unit.arrivalId && item.sampleId === unit.sampleId)
      && ['replacement', 'excess'].includes(unit.arrivalKind || ''), '后补单件引用无效');
    const hasShelf = state.shelves.some(item => item.id === unit.shelfId);
    const validStatuses = unit.arrivalKind === 'replacement'
      ? ['pendingShelf', 'stored', 'consumed', 'returned', 'scrapped', 'voided']
      : ['quarantined', 'voided'];
    const requiresShelf = ['stored', 'consumed', 'returned', 'scrapped'].includes(unit.status);
    assert(validStatuses.includes(unit.status) && (!requiresShelf || hasShelf), '后补单件库位或状态无效');
    assert(unit.status !== 'voided' || unit.correction?.reason, '冲销必须保留原因');
  }
}
function validateState(state: WarehouseState) {
  const unique = (rows: Array<{ id: string }>) => rows.every((value) => value && text(value.id)) && new Set(rows.map((value) => value.id)).size === rows.length;
  assert([state.users, state.samples, state.types, state.parcels, state.receipts, state.units, state.exceptions, state.logs, state.shelves].every(unique), '本地数据主键无效或重复');
  assert(Number.isSafeInteger(state.sequence) && Number.isSafeInteger(state.logSequence) && state.commands && typeof state.commands === 'object', '本地序号无效');
  assert(state.users.every((user) => ['buyer', 'internalBuyer', 'admin'].includes(user.role) && typeof user.active === 'boolean') && (state.users.some((user) => user.active && user.role === 'admin') || state.users.some(user => user.id === state.userId && readGrants.has(user))) && state.users.some((user) => user.id === state.userId), '本地人员数据无效');
  const has = (rows: Array<{ id: string }>, id: unknown) => rows.some((value) => value.id === id);
  assert(state.types.every((type) => text(type.code) && Number.isSafeInteger(type.nextUnit) && type.nextUnit >= 0) && new Set(state.types.map((type) => type.code)).size === state.types.length, '本地类型编号无效');
  // 规格档案的归档／可见范围／规格是可选字段：历史档案缺字段仍按公开、未归档、规格未登记处理
  assert(state.types.every((type) => (type.spec === undefined || typeof type.spec === 'string') &&
    (type.archived === undefined || typeof type.archived === 'boolean') &&
    (type.visibility === undefined || type.visibility === 'public' || type.visibility === 'private') &&
    (type.ownerId === undefined || type.ownerId === null || text(type.ownerId)) &&
    (type.category === undefined || (Array.isArray(type.category) && type.category.every(name => typeof name === 'string')))), '本地规格档案字段无效');
  assert(state.samples.every((value) => text(value.code) && int(value.quantity) && Object.prototype.hasOwnProperty.call(STATUSES, value.status) && typeof value.settled === 'boolean' && has(state.types, value.typeId) && (value.deliveryMode === 'onsite' ? value.status === 'onsite' && !value.parcelId && !value.carrier && !value.trackingNo : value.status !== 'onsite' && has(state.parcels, value.parcelId)) && has(state.users, value.ownerId) && has(state.users, value.submitterId) && Array.isArray(value.category)), '本地样品引用无效');
  assert(new Set(state.samples.map((value) => value.code)).size === state.samples.length, '本地寄样编号重复');
  assert(state.samples.every(sample => validOnsiteWorkflow(sample, state)), '现场办理记录无效');
  assert(state.receipts.every((receipt) => int(receipt.quantity) && has(state.samples, receipt.sampleId) && has(state.shelves, receipt.shelfId)), '本地收货引用无效');
  assert(state.units.every((value) => text(value.code) && Object.prototype.hasOwnProperty.call(unitLabels, value.status) && has(state.samples, value.sampleId) && has(state.types, value.typeId) && state.samples.find((row) => row.id === value.sampleId)!.typeId === value.typeId) && new Set(state.units.map((value) => value.code)).size === state.units.length, '本地单件引用无效');
  assert(state.exceptions.every((exception) => ['open', 'resolved'].includes(exception.status) && has(state.users, exception.assigneeId) && (has(state.parcels, exception.parcelId) || (!exception.parcelId && state.samples.some(value => value.id === exception.sampleId && value.deliveryMode === 'onsite'))) && (!exception.sampleId || has(state.samples, exception.sampleId))), '本地异常引用无效');
  assert(state.parcels.every((parcel) => text(parcel.carrier) && text(parcel.trackingNo)), '本地包裹数据无效');
  if (state.categoryNodes !== undefined) categoryCatalog(state);
  validateArrivals(state);
  return state;
}

const validation = { validateArrivals, validateState };
export type Validation = typeof validation;
module.exports = validation;
