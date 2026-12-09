import type { ExceptionInput, Receipt, WarehouseState } from './types.ts';
const { int, text, conflict, byKey, key, now, parcel, mint, mintUnit } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { admin, current, row, editable, log, canReadSample, received, remaining } = require('./access.ts') as import('./access.ts').Access;
const { view, exceptionView, arrivalSummary } = require('./views.ts') as import('./views.ts').Views;
const { newException } = require('./inventory.ts') as import('./inventory.ts').Inventory;

type Entry = Record<string, unknown>;
function receiveSamples(state: WarehouseState, entries: Entry[], commandId: unknown) {
  admin(state); assert(text(commandId), '收货请求缺少操作编号');
  const cid = `${current(state).id}:${text(commandId)}`;
  assert(Array.isArray(entries) && entries.length, '请选择样品，不可重复');
  // 先按规范化 sampleId 查重，指纹才有确定定义：重复行的相对次序不可判定
  const ids = entries.map((entry) => text(entry.id));
  assert(ids.every(Boolean) && new Set(ids).size === ids.length, '请选择样品，不可重复');
  const rows = entries.map((entry, i) => [ids[i], Number(entry.quantity), text(entry.shelfId), text(entry.note)])
    .sort(byKey);
  const fingerprint = JSON.stringify({ v: 2, rows });
  const record = state.commands[cid];
  if (record) {
    // 旧记录只有指纹没有版本号，必须按当时的 JSON.stringify(entries) 原样比对，不能与新指纹混比
    const expected = record.v === 2 ? fingerprint : JSON.stringify(entries);
    if (record.fingerprint !== expected) conflict('操作编号已用于其他收货内容');
    return record.result;
  }
  // 编号格式只约束新操作，排在重放之后，历史短编号仍可重放
  assert(/^[A-Za-z0-9-]{16,96}$/.test(text(commandId)), '收货请求编号无效');
  // 有收货痕迹却没有原结果时服务端无法按编号定性，再写一次就是重复入账：fail-closed，交给页面核实
  if (state.receipts.some((receipt) => receipt.commandBy === current(state).id && receipt.commandId === text(commandId))) {
    conflict('该操作编号已有收货记录但缺少原结果，请联系管理员核实');
  }
  entries.forEach((entry, i) => { const value = row(state, ids[i]); assert(value.status === 'transit' && !value.settled, '该寄样已结算或尚未寄出'); assert(int(entry.quantity) && Number(entry.quantity) <= remaining(state, value), '本次实收不能超过待收数量，超收请补建记录'); assert(state.shelves.some((shelf) => shelf.id === text(entry.shelfId) && !shelf.deleted), '请选择有效货架'); if (Number(entry.quantity) < remaining(state, value)) assert(text(entry.note), '请填写少件说明'); });
  const result = entries.map((entry, i) => {
    const value = row(state, ids[i]); const receipt: Receipt = { id: key(state, 'receipt'), sampleId: value.id, quantity: Number(entry.quantity), shelfId: text(entry.shelfId), shelfName: state.shelves.find(shelf => shelf.id === text(entry.shelfId))!.name, receiver: current(state).name, receivedAt: now(), note: text(entry.note), commandId: text(commandId), commandBy: current(state).id };
    state.receipts.push(receipt); mint(state, value, receipt); value.receipt = receipt;
    if (received(state, value) === value.quantity) { value.settled = true; value.status = 'stored'; }
    else if (!state.exceptions.some((exception) => exception.sampleId === value.id && exception.kind === 'quantity' && exception.status === 'open')) newException(state, value, { kind: 'quantity', note: receipt.note, assigneeId: state.users.some(user => user.id === value.ownerId && user.active) && !value.handoverPending ? value.ownerId : current(state).id });
    log(state, value, '签收入库', `本次实收 ${entry.quantity} 件，货架 ${state.shelves.find((shelf) => shelf.id === text(entry.shelfId))!.name}`); return view(state, value);
  });
  state.commands[cid] = { v: 2, fingerprint, result }; return result;
}
function disposeUnits(state: WarehouseState, sampleId: string, unitIds: string[], action: string, reasonValue: unknown, destinationValue: unknown) {
  admin(state); const value = row(state, sampleId);
  assert(['consumed', 'returned', 'scrapped'].includes(action) && text(reasonValue), '请选择处置动作并填写原因');
  assert(action !== 'returned' || text(destinationValue), '退样请填写去向/运单');
  assert(Array.isArray(unitIds) && unitIds.length && new Set(unitIds).size === unitIds.length, '请选择不重复的单件');
  const units = unitIds.map((id) => state.units.find((item) => item.id === id)); assert(units.every((item) => item && item.sampleId === sampleId && item.status === 'stored'), '单件不存在、已处置或不属于该寄样');
  units.forEach((item) => Object.assign(item!, { status: action, reason: text(reasonValue), destination: text(destinationValue), disposedAt: now(), actor: current(state).name }));
  log(state, value, ({ consumed: '消耗', returned: '退样', scrapped: '报废' } as Record<string, string>)[action], `${units.map((item) => item!.code).join('、')}；${text(reasonValue)}${destinationValue ? `；去向 ${text(destinationValue)}` : ''}`); return view(state, value);
}
function openException(state: WarehouseState, sampleId: string, fields: ExceptionInput) {
  const value = row(state, sampleId); editable(state, value); assert(fields.kind !== 'unclaimed', '无档案包裹请使用待认领入口'); return exceptionView(state, newException(state, value, fields));
}
function addExceptionNote(state: WarehouseState, id: string, note: unknown) {
  const exception = state.exceptions.find((item) => item.id === id); assert(exception && exception.status === 'open' && (current(state).role === 'admin' || (current(state).id === exception.assigneeId && !exception.handoverPending && (exception.sampleId ? canReadSample(state.samples.find(value => value.id === exception.sampleId), current(state)) : current(state).role === 'internalBuyer'))), '无异常跟进权限'); assert(text(note), '请填写跟进说明'); exception.notes!.push({ note: text(note), actorId: current(state).id, actor: current(state).name, time: now() }); log(state, exception.sampleId ? row(state, exception.sampleId) : null, '异常跟进', text(note), exception.parcelId); return exceptionView(state, exception);
}
function resolveException(state: WarehouseState, id: string, fields: Entry) {
  admin(state); const exception = state.exceptions.find((item) => item.id === id); assert(exception && exception.status === 'open' && text(fields.resolution), '请选择未解决异常并填写处理结果'); assert(exception.kind !== 'unclaimed' || exception.sampleId, '请先关联认领记录');
  const value = exception.sampleId ? row(state, exception.sampleId) : null;
  if (fields.shortClose) {
    assert(exception.kind === 'quantity' && value && value.status === 'transit' && !value.settled, '仅运输中的数量异常可短收结清');
    const actual = received(state, value);
    assert(actual < value.quantity, '已收齐，请刷新记录');
    value.settled = true;
    value.status = 'stored';
    value.shortClosedAt = now();
    value.shortCloseReason = text(fields.resolution);
    value.shortCloseSnapshot = { declared: value.quantity, received: actual, shortage: value.quantity - actual,
      evidence: value.shortCloseReason, closedAt: value.shortClosedAt, operationKey: 'short-close:' + exception.id };
  }
  if (exception.kind === 'quantity') assert(value!.settled, '请先补收齐或明确短收结清');
  Object.assign(exception, { status: 'resolved', resolution: text(fields.resolution), resolvedAt: now(), resolvedBy: current(state).id }); log(state, value, '解决异常', text(exception.resolution), exception.parcelId); return exceptionView(state, exception);
}
function receiveLateArrival(state: WarehouseState, sampleId: string, fields: Entry) {
  admin(state);
  const sample = row(state, sampleId);
  assert(sample.shortCloseSnapshot, '此寄样没有可核对的短少结案快照');
  const evidenceRef = text(fields.evidenceRef);
  const quantity = Number(fields.quantity);
  const carrier = text(fields.carrier);
  const trackingNo = text(fields.trackingNo).replace(/\s/g, '').toUpperCase();
  assert(evidenceRef && evidenceRef.length <= 120 && int(quantity) && quantity <= 100, '请填写可核实的批次凭据和 1–100 件实收量');
  assert(Boolean(carrier) === Boolean(trackingNo) && carrier.length <= 60 && trackingNo.length <= 100,
    '新运单需要快递公司和运单号');
  state.arrivals ||= [];
  const parcelId = carrier ? parcel(state, carrier, trackingNo).id : sample.parcelId!;
  const previous = state.arrivals.find(item => item.sampleId === sampleId && item.evidenceRef === evidenceRef);
  if (previous) {
    assert(previous.quantity === quantity && previous.parcelId === parcelId, '该批次凭据已用于其他内容');
    return { id: previous.id };
  }
  const unfilled = arrivalSummary(state, sample, 0).unfilledQty!;
  const batch = { id: key(state, 'arrival'), sampleId, parcelId, evidenceRef, quantity, receiverId: current(state).id,
    receivedAt: now(), operationKey: 'arrival:' + sampleId + ':' + evidenceRef };
  state.arrivals.push(batch);
  for (let index = 0; index < quantity; index += 1) {
    const replacement = index < unfilled;
    mintUnit(state, sample, { arrivalId: batch.id, arrivalKind: replacement ? 'replacement' : 'excess',
      status: replacement ? 'pendingShelf' : 'quarantined', receivedAt: batch.receivedAt });
  }
  log(state, sample, '后补到货', batch.id + ' · 实收 ' + quantity + ' 件', parcelId);
  return { id: batch.id };
}
function shelveLateUnit(state: WarehouseState, sampleId: string, unitId: string, shelfId: string) {
  admin(state);
  const sample = row(state, sampleId);
  const unit = state.units.find(item => item.id === unitId && item.sampleId === sampleId);
  assert(unit?.arrivalKind === 'replacement' && state.shelves.some(shelf => shelf.id === shelfId && !shelf.deleted), '请选择可上架的抵补单件和有效库位');
  if (unit.status === 'stored' && unit.shelfId === shelfId) return { id: unit.id };
  assert(unit.status === 'pendingShelf', '单件已流转，请刷新');
  Object.assign(unit, { shelfId, status: 'stored', shelvedAt: now() });
  log(state, sample, '后补上架', unit.code + ' · ' + shelfId);
  return { id: unit.id };
}
function correctLateUnit(state: WarehouseState, sampleId: string, unitId: string, expectedStatus: string, rawReason: unknown) {
  admin(state);
  const sample = row(state, sampleId);
  const unit = state.units.find(item => item.id === unitId && item.sampleId === sampleId);
  const reason = text(rawReason);
  assert(unit?.arrivalId && reason && reason.length <= 200, '请选择后补单件并填写更正原因');
  if (unit.status === 'voided' && unit.correction?.reason === reason && unit.correction.previous === expectedStatus) return { id: unit.id };
  assert(['pendingShelf', 'quarantined', 'stored'].includes(expectedStatus) && unit.status === expectedStatus,
    '单件状态已变化或实物已离库，请先核实流转记录');
  unit.correction = { reason, previous: unit.status, at: now(), actorId: current(state).id,
    operationKey: 'arrival-correction:' + unit.id };
  unit.status = 'voided';
  log(state, sample, '冲销误录后补件', unit.code + ' · ' + reason);
  return { id: unit.id };
}
function openUnclaimedParcel(state: WarehouseState, fields: ExceptionInput) {
  admin(state); const foundParcel = parcel(state, fields.carrier, fields.trackingNo); assert(!state.exceptions.some((exception) => exception.parcelId === foundParcel.id && exception.kind === 'unclaimed' && exception.status === 'open'), '该包裹已有待认领异常'); const exception = newException(state, null, { ...fields, kind: 'unclaimed' }, foundParcel.id); return { parcel: foundParcel, exception: exceptionView(state, exception) };
}
function linkParcelException(state: WarehouseState, id: string, sampleId: string) {
  admin(state); const exception = state.exceptions.find((item) => item.id === id); const value = row(state, sampleId); assert(exception && exception.kind === 'unclaimed' && exception.status === 'open' && !exception.sampleId && value.parcelId === exception.parcelId, '请选择该待认领包裹对应的寄样记录'); exception.sampleId = value.id; log(state, value, '认领包裹', '关联寄样档案，仍需核收'); return exceptionView(state, exception);
}

const commands = { receiveSamples, disposeUnits, openException, addExceptionNote, resolveException,
  receiveLateArrival, shelveLateUnit, correctLateUnit, openUnclaimedParcel, linkParcelException };
export type ReceiptCommands = typeof commands;
module.exports = commands;
