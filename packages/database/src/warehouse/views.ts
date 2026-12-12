import type { ArrivalSummary, LogEntry, Sample, SampleView, Shelf, Unit, WarehouseException, WarehouseState } from './types.ts';
const { clone, STATUSES, unitLabels, numberPrefixes, stripOperation } = require('./core.ts') as import('./core.ts').Core;
const { current, canReadSample, scopedReadState, own, canShip, mayViewSensitive, presentedUser,
  typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable, received, remaining, readGrants, hasSensitiveGrant } = require('./access.ts') as import('./access.ts').Access;
const { categoryChoices } = require('./categories.ts') as import('./categories.ts').Categories;
const { onsitePhase, onsiteProgress, ONSITE_LABELS } = require('./onsite.ts') as import('./onsite.ts').Onsite;

const CHANGE_FIELDS: Record<string, string> = {
  name: '样品名称', brand: '品牌', category: '分类', spec: '规格', quantity: '寄样数量',
  supplier: '厂家', description: '说明', sellingPoints: '卖点', carrier: '快递公司',
  trackingNo: '运单号', cost: '成本', contact: '供货联系方式',
};
function sheetChanges(before: Sample['sheet'] | null, after: Sample['sheet']) {
  if (before?.name === after?.name && before?.fileId === after?.fileId && before?.visibility === after?.visibility) return [];
  const label = (sheet: Sample['sheet'] | null) => !sheet ? '' : sheet.visibility === 'public' ? '公开规格表' : '保密原件';
  const replaced = before && after && (before.fileId !== after.fileId || before.name !== after.name);
  const restricted = [before, after].some(sheet => sheet && sheet.visibility !== 'public');
  return [{ field: '商品信息表', before: label(before), after: (replaced ? '已替换 · ' : '') + label(after),
    ...(restricted ? { sensitive: true, privateSheet: true } : {}) }];
}
function sampleChanges(before: Sample, after: Sample) {
  const changes: Array<Record<string, unknown>> = sheetChanges(before.sheet, after.sheet);
  for (const [key, field] of Object.entries(CHANGE_FIELDS)) {
    const format = (value: unknown) => Array.isArray(value) ? value.join(' / ') : String(value ?? '');
    const oldValue = format(before[key]);
    const newValue = format(after[key]);
    if (oldValue !== newValue) changes.push({ field, before: oldValue, after: newValue,
      ...(['cost','contact'].includes(key) ? { sensitive: true } : {}) });
  }
  const previous = before.images || [];
  const next = after.images || [];
  for (let i = 0; i < Math.max(previous.length, next.length); i++) {
    const oldKind = before.imageKinds?.[i] || '未分组';
    const newKind = after.imageKinds?.[i] || '未分组';
    if (previous[i] === next[i] && oldKind === newKind) continue;
    changes.push({field: `图片 ${i + 1}`, before: previous[i] ? oldKind : '',
      after: next[i] ? (previous[i] && previous[i] !== next[i] ? '已替换 · ' + newKind : newKind) : ''});
  }
  return changes;
}
function projectLogs(state: WarehouseState, rows: LogEntry[]) {
  const viewer = current(state);
  const samples = new Map(state.samples.map((item) => [item.id,item]));
  return rows.map((row) => {
    const copy: LogEntry = { ...row };
    delete copy.scanRequestId;
    const sample = samples.get(row.sampleId);
    if (sample) {
      copy.sampleCode = row.sampleCode || sample.code;
      copy.archived = Boolean(sample.deleted);
    }
    if (row.changes) copy.changes = row.changes.filter(change =>
      (!change.sensitive || mayViewSensitive(state, viewer)) && (!change.privateSheet || viewer.role === 'admin'));
    return copy;
  });
}
function exceptionView(state: WarehouseState, exception: WarehouseException) {
  const user = state.users.find((value) => value.id === exception.assigneeId);
  return { ...clone(exception), assigneeName: exception.handoverPending ? '待指派' : user ? user.name : '', notes: clone(exception.notes || []) };
}
function arrivalSummary(state: WarehouseState, sample: Sample, availableQty: number): ArrivalSummary {
  const late = state.units.filter(unit => unit.sampleId === sample.id && unit.arrivalId && unit.status !== 'voided');
  const close = sample.shortCloseSnapshot;
  return {
    declaredQty: sample.quantity,
    actualArrivalQty: received(state, sample) + late.length,
    closedShortageQty: close?.shortage ?? null,
    unfilledQty: close ? Math.max(0, close.shortage - late.filter(unit => unit.arrivalKind === 'replacement').length) : null,
    excessPendingQty: late.filter(unit => unit.arrivalKind === 'excess' && unit.status === 'quarantined').length,
    availableQty,
  };
}
function unitView(state: WarehouseState, sample: Sample, unit: Unit) {
  const copy = { ...unit };
  if (!own(state, sample)) {
    delete copy.reason;
    delete copy.destination;
    delete copy.correction;
  }
  return copy;
}
function view(state: WarehouseState, value: Sample) {
  const user = current(state); const sensitive = mayViewSensitive(state, user); const logistics = own(state, value);
  const copy = clone(value) as SampleView; const type = state.types.find((item) => item.id === value.typeId)!;
  delete copy.onsiteWorkflow;
  // 档案标识也是可见字段：无权查阅该档案时，寄样视图不代为透露档案关联 ID 与编号
  if (copy.sheet) {
    if ((user.role === 'admin' && sensitive) || copy.sheet.visibility === 'public') delete copy.sheet.fileId;
    else delete copy.sheet;
  }
  const typeReadable = batchTypeReadable(state, value, user);
  copy.typeCode = typeReadable ? type.code : '';
  copy.typeId = typeReadable ? value.typeId : '';
  copy.typeReadable = typeReadable;
  copy.ownerName = value.handoverPending ? '待指派' : state.users.find((item) => item.id === value.ownerId)!.name;
  copy.submitterName = state.users.find((item) => item.id === value.submitterId)!.name;
  copy.statusLabel = STATUSES[value.status]; copy.statusTheme = ({ onsite: 'warning', pending: 'warning', transit: 'primary', stored: 'success' } as Record<string, string>)[value.status];
  const allowUpdate = readGrants.get(user)?.update !== false;
  copy.canShip = allowUpdate && canShip(state, value); copy.canEdit = allowUpdate && own(state, value);
  copy.canReceive = allowUpdate && user.role === 'admin' && value.status === 'transit' && !value.settled;
  copy.sensitiveVisible = sensitive; copy.logisticsVisible = logistics && value.deliveryMode !== 'onsite';
  copy.receivedQuantity = received(state, value); copy.remainingQuantity = remaining(state, value); copy.receivableQuantity = copy.remainingQuantity; copy.historicalGap = value.quantity - copy.receivedQuantity;
  copy.units = state.units.filter((item) => item.sampleId === value.id).map((item) => ({ ...unitView(state, value, item), ...(typeReadable ? {} : { typeId: '', code: '' }), shelfName: (state.shelves.find((shelf) => shelf.id === item.shelfId) || {}).name || '', statusLabel: unitLabels[item.status] }));
  copy.stockQuantity = copy.units.filter((item) => item.status === 'stored').length;
  copy.arrivalSummary = arrivalSummary(state, value, copy.stockQuantity);
  if (!logistics) {
    delete copy.shortCloseSnapshot;
    delete copy.shortCloseReason;
  }
  copy.arrivals = logistics ? (state.arrivals || []).filter(item => item.sampleId === value.id)
    .map(({ id, parcelId, evidenceRef, receivedAt, quantity }) => ({
      id, parcel: state.parcels.find(item => item.id === parcelId), evidenceRef, receivedAt, quantity,
    })) : [];
  copy.receipts = clone(state.receipts.filter((item) => item.sampleId === value.id));
  copy.exceptions = state.exceptions.filter((item) => item.sampleId === value.id && (logistics || (item.assigneeId === user.id && !item.handoverPending))).map((item) => { const exception = exceptionView(state, item); if (!logistics) delete exception.parcelId; return exception; });
  copy.shelfName = value.receipt ? (state.shelves.find((item) => item.id === value.receipt!.shelfId) || {}).name || '待分配' : '待分配';
  copy.icon = ({ 家居生活: 'shop', 食品饮料: 'gift', 个护美妆: 'heart' } as Record<string, string>)[value.category[0]] || 'image'; copy.color = ({ 家居生活: 'blue', 食品饮料: 'orange', 个护美妆: 'green' } as Record<string, string>)[value.category[0]] || 'blue';
  if (!sensitive) { delete copy.cost; delete copy.contact; }
  if (copy.logisticsVisible) copy.parcel = clone(state.parcels.find((item) => item.id === value.parcelId));
  else { if (!copy.canShip) { delete copy.carrier; delete copy.trackingNo; } delete copy.parcelId; copy.receipts = []; if (copy.receipt) copy.receipt = { ...copy.receipt, note: '' }; }
  // view() 是唯一读出口，两个分支之后统一剔除，首次返回与 commands 重放返回因此逐字节一致
  copy.receipts = copy.receipts.map(stripOperation);
  if (copy.receipt) copy.receipt = stripOperation(copy.receipt);
  copy.nextAction = value.status === 'onsite' ? '待管理员收样' : value.status === 'pending' ? `待 ${copy.ownerName} 寄出` : (value.settled ? '核收已结算' : '待管理员核收');
  if (value.onsiteWorkflow && canReadSample(value, user)) {
    const progress = onsiteProgress(value, copy.stockQuantity);
    copy.onsiteProgress = progress;
    copy.statusLabel = copy.nextAction = progress.label;
    copy.receivedQuantity = progress.receivedQuantity ?? 0;
    copy.historicalGap = value.quantity - copy.receivedQuantity;
    copy.remainingQuantity = copy.receivableQuantity = progress.phase === 'awaitingReceipt' ? value.quantity : 0;
    copy.arrivalSummary.actualArrivalQty = progress.receivedQuantity ?? 0;
    if (progress.phase === 'stocked') {
      copy.status = 'stored';
      copy.statusTheme = 'success';
      copy.settled = true;
      copy.shelfName = value.onsiteWorkflow.stock!.shelfName;
    }
  }
  return copy;
}
function tasks(state: WarehouseState) {
  const all: Array<Record<string, unknown>> = []; const admins = state.users.filter((value) => value.active && value.role === 'admin'); const receiving = admins[0];
  state.samples.forEach((value) => {
    if (value.deliveryMode === 'onsite' && value.deleted) return;
    const phase = onsitePhase(value);
    if (phase) {
      if (phase !== 'stocked' && receiving) all.push({ id: `task-${value.id}`, kind: 'onsite', sampleId: value.id, parcelId: '',
        title: value.name, reason: ONSITE_LABELS[phase], assigneeId: receiving.id, assigneeName: receiving.name });
      return;
    }
    if (value.status === 'pending' || !value.settled) {
      const assigned = value.status === 'pending' && !value.deleted && !value.handoverPending ? state.users.find((item) => item.id === value.ownerId) : receiving;
      if (!assigned) return;
      all.push({ id: `task-${value.id}`, kind: value.status === 'onsite' ? 'onsite' : value.status === 'pending' ? 'ship' : 'receive', sampleId: value.id, parcelId: value.parcelId, title: value.name, reason: (value.deleted ? '归档后由管理员接管 · ' : '') + (value.status === 'onsite' ? '待管理员收样' : value.status === 'pending' ? '待寄出' : `待核收 ${remaining(state, value)} 件`), assigneeId: assigned.id, assigneeName: assigned.name });
    }
  });
  state.exceptions.filter((exception) => exception.status === 'open').forEach((exception) => { const archived = exception.sampleId && state.samples.some((value) => value.id === exception.sampleId && value.deleted); const assigned = archived || exception.handoverPending ? receiving : state.users.find((item) => item.id === exception.assigneeId); if (!assigned) return; all.push({ id: `task-${exception.id}`, kind: exception.sampleId ? 'exception' : 'unclaimed', sampleId: exception.sampleId || '', parcelId: exception.parcelId, exceptionId: exception.id, title: exception.kind === 'unclaimed' ? '待认领包裹' : '样品异常', reason: (archived ? '归档后由管理员接管 · ' : '') + exception.note, assigneeId: assigned.id, assigneeName: assigned.name }); });
  return all.filter((value) => current(state).role === 'admin' || value.assigneeId === current(state).id).map((value) => { if (current(state).role !== 'admin' && value.sampleId && !state.samples.some((row) => row.id === value.sampleId && own(state, row))) { const copy = { ...value }; delete copy.parcelId; return copy; } return value; });
}
function shelfUsage(state: WarehouseState, shelf: Shelf) {
  const activeIds = new Set(state.samples.filter(sample => !sample.deleted).map(sample => sample.id));
  const stored = state.units.filter(unit => unit.shelfId === shelf.id && unit.status === 'stored');
  const referencedBy = new Set(state.receipts.filter(receipt =>
    receipt.shelfId === shelf.id && activeIds.has(receipt.sampleId)).map(receipt => receipt.sampleId));
  for (const sample of state.samples) {
    if (!sample.deleted && (sample.receipt?.shelfId === shelf.id || sample.onsiteWorkflow?.stock?.shelfId === shelf.id)) referencedBy.add(sample.id);
  }
  for (const unit of stored) if (activeIds.has(unit.sampleId)) referencedBy.add(unit.sampleId);
  return { ...shelf, count: referencedBy.size, stockQuantity: stored.length };
}
function snapshot(state: WarehouseState) {
  const scoped = scopedReadState(state);
  const user = current(scoped); const samples = scoped.samples.filter((value) => !value.deleted).map((value) => view(scoped, value));
  const archivedSamples = user.role === 'admin' ? scoped.samples.filter(value => value.deleted).map(value => view(scoped, value)) : [];
  const grouped = new Map<string, string[]>();
  for (const sample of [...samples, ...archivedSamples]) {
    if (!sample.typeId) continue;
    if (!grouped.has(sample.typeId)) grouped.set(sample.typeId, []);
    grouped.get(sample.typeId)!.push(sample.id);
  }
  const batchGroups = Array.from(grouped, ([typeId, batchIds]) => ({ typeId, batchIds }));
  const permittedParcels = scoped.parcels.filter((parcel) => user.role === 'admin' || scoped.samples.some((value) => value.parcelId === parcel.id && own(scoped, value) && !value.deleted) || scoped.exceptions.some((exception) => exception.kind === 'unclaimed' && exception.parcelId === parcel.id && exception.assigneeId === user.id && !exception.handoverPending && (!exception.sampleId || scoped.samples.some((row) => row.id === exception.sampleId && !row.deleted))));
  const categoryNodes = categoryChoices(scoped);
  const categories = categoryNodes.filter(node => !node.parentId).map(root => ({
    name: root.name, children: categoryNodes.filter(node => node.parentId === root.id).map(node => node.name),
  }));
  const sensitivePolicy = user.role === 'admin' ? { locked: Boolean(scoped.sensitiveLocked), canRestore: hasSensitiveGrant(user) } : undefined;
  return clone({ user: presentedUser(scoped, user), presentationMode: scoped.presentationMode === true, sensitivePolicy, numberPrefixes: user.role === 'admin' ? numberPrefixes(scoped) : undefined, users: (user.role === 'admin' ? scoped.users : [user]).map(member => presentedUser(scoped, member)), categories, categoryNodes, samples, archivedSamples, batchGroups, types: scoped.types.filter((type) => typeVisible(scoped, type, user)).map((type) => ({ ...type, spec: type.spec || '', archived: Boolean(type.archived), visibility: type.visibility === 'public' ? 'public' : 'private', shared: typeShared(scoped, type, user), category: typeCategory(scoped, type, user), selectable: typeSelectable(scoped, type, user), stockQuantity: scoped.units.filter((value) => value.typeId === type.id && value.status === 'stored').length })), parcels: permittedParcels.map((parcel) => ({ ...parcel, sampleIds: scoped.samples.filter((value) => value.parcelId === parcel.id && (user.role === 'admin' || (!value.deleted && own(scoped, value)))).map((value) => value.id) })), tasks: tasks(scoped), unclaimedExceptions: scoped.exceptions.filter((exception) => exception.kind === 'unclaimed' && (user.role === 'admin' || (exception.assigneeId === user.id && !exception.handoverPending && (!exception.sampleId || scoped.samples.some((row) => row.id === exception.sampleId && !row.deleted))))).map((exception) => exceptionView(scoped, exception)), shelves: scoped.shelves.filter(shelf => !shelf.deleted).map(shelf => shelfUsage(scoped, shelf)), counts: { total: samples.length, pending: samples.filter((value) => value.status === 'pending').length, transit: samples.filter((value) => value.status === 'transit').length, stored: samples.filter((value) => value.status === 'stored').length, mine: samples.filter((value) => value.ownerId === user.id).length, stock: scoped.units.filter((value) => value.status === 'stored').length }, logs: projectLogs(scoped, scoped.logs.filter((entry) => user.role === 'admin' || scoped.samples.some((value) => value.id === entry.sampleId && !value.deleted && own(scoped, value)))) });
}

const views = { sheetChanges, sampleChanges, projectLogs, exceptionView, arrivalSummary, unitView, view, tasks, shelfUsage, snapshot };
export type Views = typeof views;
module.exports = views;
