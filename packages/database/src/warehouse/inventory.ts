import type { ExceptionInput, Sample, ShelfCommand, WarehouseException, WarehouseState } from './types.ts';
const { text, clone, key, now } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { admin, current, log, canTakeDuty, scopedReadState, typeVisible, batchTypeReadable } = require('./access.ts') as import('./access.ts').Access;
const { shelfUsage, unitView, view } = require('./views.ts') as import('./views.ts').Views;

function maintainShelf(state: WarehouseState, command: ShelfCommand) {
  admin(state);
  const { operation, id, name } = command || {};
  let shelf = state.shelves.find(entry => entry.id === id && !entry.deleted);
  const before = shelf?.name || '';
  if (operation !== 'add') {
    assert(shelf, '货架已删除，请刷新');
    assert(before === command.previousName, '货架名称已变化，请刷新');
  }
  if (operation === 'add' || operation === 'rename') {
    assert(typeof name === 'string' && text(name), '请填写货架名称');
    assert(!state.shelves.some(entry => !entry.deleted && entry.name === text(name) &&
      (operation === 'add' || entry.id !== id)), '已存在同名货架');
  }
  if (operation === 'add') {
    const newId = key(state, 'shelf');
    shelf = { id: newId, code: newId, name: text(name) };
    state.shelves.push(shelf);
  } else {
    // Capture legacy receipt names before the first rename or removal.
    for (const receipt of [...state.receipts, ...state.samples.map(sample => sample.receipt).filter(Boolean)]) {
      if (receipt!.shelfId === id && !receipt!.shelfName) receipt!.shelfName = before;
    }
    if (operation === 'rename') shelf!.name = text(name);
    else {
      assert(operation === 'remove', '货架操作无效');
      const usage = shelfUsage(state, shelf!);
      assert(!usage.count && !usage.stockQuantity, '仍有关联样品或在库实物，无法删除货架');
      shelf!.deleted = true;
    }
  }
  const after = shelf!.deleted ? '' : shelf!.name;
  const action = ({ add: '新增货架', rename: '重命名货架', remove: '删除货架' } as Record<string, string>)[operation || ''];
  log(state, null, action, [before, after].filter(Boolean).join(' → '));
  Object.assign(state.logs[0], { sampleName: after || before, objectKind: 'shelf', objectId: shelf!.id,
    objectName: after || before, changes: [{ field: '货架名称', before, after }] });
  return { id: shelf!.id };
}
function newException(state: WarehouseState, sample: Sample | null, fields: ExceptionInput, parcelId?: string): WarehouseException {
  assert((['quantity', 'damaged', 'wrong', 'other', 'unclaimed'] as unknown[]).includes(fields.kind), '异常类型无效');
  assert(text(fields.note), '请填写异常说明');
  const assigneeId = (fields.assigneeId || (sample && sample.ownerId) || current(state).id) as string;
  assert(canTakeDuty(state.users.find(user => user.id === assigneeId), sample), '请选择可查看此事项的有效负责人');
  const exception: WarehouseException = { id: key(state, 'exception'), sampleId: sample ? sample.id : '', parcelId: parcelId || sample!.parcelId, kind: fields.kind as string, note: text(fields.note), assigneeId, status: 'open', createdAt: now(), notes: [] };
  state.exceptions.push(exception); log(state, sample, '登记异常', text(exception.note), exception.parcelId); return exception;
}
function resolveWarehouseCode(state: WarehouseState, codeValue: unknown) {
  const scoped = scopedReadState(state);
  current(scoped); const code = text(codeValue).replace(/^SENCHE:(SAMPLE|SHELF|TYPE|UNIT):/, '');
  const sample = scoped.samples.find((item) => item.code === code || item.id === code); const unit = scoped.units.find((item) => item.code === code || item.id === code);
  if (unit) {
    const source = scoped.samples.find((item) => item.id === unit.sampleId)!; const readerForUnit = current(scoped);
    if (source.deleted && readerForUnit.role !== 'admin') return null;
    // 单件扫码与寄样视图、货架扫码同一规则：无权查阅档案时不带出档案标识与带前缀的单件编号
    const hidden = !batchTypeReadable(scoped, source, readerForUnit);
    return { kind: 'unit', sampleId: source.id, unitId: unit.id, units: clone([{ ...unitView(scoped, source, unit), code: hidden ? '' : unit.code, typeId: hidden ? '' : unit.typeId }]) };
  }
  if (sample && code === sample.id && (!sample.deleted || current(scoped).role === 'admin')) return { kind: 'sample', sampleId: sample.id };
  const type = scoped.types.find((item) => item.code === code || item.id === code); const shelf = scoped.shelves.find((item) => item.code === code || item.id === code || code === `senche://shelf/${item.id}`);
  // 私有档案不通过扫码扩大可见范围；归档档案仍按原编号可查，既有寄样、单件与库存归属不变
  if (shelf?.deleted) return { kind: 'deletedShelf' };
  if (type && !typeVisible(scoped, type)) return null;
  if (!type && !shelf) return sample && (!sample.deleted || current(scoped).role === 'admin') ? { kind: 'sample', sampleId: sample.id } : null;
  const units = scoped.units.filter((item) => item.status === 'stored' && (type ? item.typeId === type.id : item.shelfId === shelf!.id));
  // 货架视图也按可见字段过滤：无权查阅的档案不借货架扫码带出编号或寄样资料，本人归属仍可查
  const reader = current(scoped);
  const readable = (item: Sample) => batchTypeReadable(scoped, item, reader);
  const result: Record<string, unknown> = { kind: type ? 'type' : 'shelf', units: clone(units.map((item) => {
    // 单件编号带档案编号前缀：与寄样视图同一规则，无权查阅时只留物理归属，不留档案标识
    const hidden = !readable(scoped.samples.find(sample => sample.id === item.sampleId)!);
    return { id: item.id, code: hidden ? '' : item.code, typeId: hidden ? '' : item.typeId, shelfId: item.shelfId, status: item.status };
  })), samples: scoped.samples.filter((item) => (!item.deleted || current(scoped).role === 'admin') && readable(item) && (type ? item.typeId === type.id : units.some(un => un.sampleId === item.id))).map((item) => view(scoped, item)) };
  if (type) { result.typeId = type.id; result.type = { ...type, stockQuantity: units.length }; } else result.shelfId = shelf!.id;
  return result;
}

const inventory = { maintainShelf, newException, resolveWarehouseCode };
export type Inventory = typeof inventory;
module.exports = inventory;
