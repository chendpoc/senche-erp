const int = (v) => Number.isSafeInteger(Number(v)) && Number(v) > 0 && Number(v) <= 10000;
const text = (v) => String(v || '').trim();
const assert = (v, message) => { if (!v) throw new Error(message); };
// 编号冲突是唯一需要页面区分处理的业务错误：handler 只透传带此码的错误
const conflict = (message) => { const error = new Error(message); error.code = 'RECEIPT_CONFLICT'; throw error; };
const STATUSES = { onsite: '现场提报 · 未入库', pending: '待寄出', transit: '运输中', stored: '核收结算' };
const ONSITE_COMMANDS = { registerOnsiteReceipt: 'receipt', confirmOnsiteStock: 'stock' };
const ONSITE_LABELS = { awaitingReceipt: '待管理员收样', awaitingStock: '已收样，未入库', needsReview: '待核对', stocked: '已入库' };
const ONSITE_REQUEST = /^[a-z0-9-]{16,96}$/i;
const ONSITE_DIGEST = /^[a-f0-9]{64}$/;
const ONSITE_NODE = /^[a-z0-9][a-z0-9-]{0,95}$/i;
const onsiteMatch = (value, pattern) => typeof value === 'string' && pattern.test(value);
const CATEGORIES = [
  { name: '家居生活', children: ['杯壶器皿', '家纺收纳', '清洁日用'] },
  { name: '食品饮料', children: ['休闲零食', '茶饮冲调'] },
  { name: '个护美妆', children: ['身体护理', '护肤彩妆'] },
];

// Older warehouse documents contain category paths but no catalog. Fixed seed IDs let both
// reads and the first catalog mutation refer to the same legacy nodes without a read-side write.
const DEFAULT_CATEGORY_NODES = CATEGORIES.flatMap((group, i) => {
  const parentId = 'initial-category-' + i;
  return [{ id: parentId, parentId: '', name: group.name }, ...group.children.map((name, j) =>
    ({ id: parentId + '-' + j, parentId, name }))];
});
function categoryCatalog(state) {
  const nodes = state.categoryNodes === undefined ? DEFAULT_CATEGORY_NODES : state.categoryNodes;
  assert(Array.isArray(nodes), '分类目录无效');
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map();
  for (const node of nodes) {
    assert(text(node.id) && text(node.name) === node.name && node.name && byId.size === nodes.length, '分类节点无效');
    const siblings = children.get(node.parentId) || [];
    assert(!siblings.some(sibling => sibling.name === node.name), '同级分类名称重复');
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  const rows = [];
  const pending = (children.get('') || []).slice().reverse().map(node => ({ node, path: [node.name] }));
  while (pending.length) {
    const { node, path } = pending.pop();
    rows.push({ ...node, path });
    const descendants = children.get(node.id) || [];
    for (let i = descendants.length - 1; i >= 0; i--) {
      const child = descendants[i];
      pending.push({ node: child, path: path.concat(child.name) });
    }
  }
  assert(rows.length === nodes.length, '分类父级无效');
  return rows;
}
function selectedCategory(rows, record) {
  if (record.categoryId) return rows.find(node => node.id === record.categoryId);
  const path = record.category;
  return Array.isArray(path) && rows.find(node => node.path.length === path.length && node.path.every((name, i) => name === path[i]));
}
function categoryChoices(state) {
  const rows = categoryCatalog(state);
  const used = new Set(state.samples.filter(sample => !sample.deleted).map(sample => selectedCategory(rows, sample)?.id));
  const parents = new Set(rows.map(node => node.parentId));
  return rows.map(node => ({ ...node, hasChildren: parents.has(node.id), hasSamples: used.has(node.id) }));
}
function maintainCategory(state, command) {
  admin(state);
  const { operation, id, parentId = '', name } = command || {};
  const rows = categoryChoices(state);
  const target = rows.find(node => node.id === id);
  const before = target ? target.path.join(' / ') : '';
  const nodes = rows.map(node => ({ id: node.id, parentId: node.parentId, name: node.name }));
  if (operation !== 'add') {
    assert(target, '分类已删除，请刷新');
    assert(command.previousName === target.name, '分类名称已变化，请刷新');
  }
  let objectId = id;
  if (operation === 'add' || operation === 'rename') {
    assert(typeof name === 'string' && text(name), '请填写分类名称');
    const parent = operation === 'add' ? parentId : target.parentId;
    assert(parent === '' || rows.some(node => node.id === parent), '父分类已删除，请刷新');
    assert(!nodes.some(node => node.parentId === parent && node.name === text(name) &&
      (operation === 'add' || node.id !== id)), '同级已存在该分类名称');
    if (operation === 'add') {
      objectId = key(state, 'category');
      nodes.push({ id: objectId, parentId: parent, name: text(name) });
    } else {
      nodes.find(node => node.id === id).name = text(name);
    }
  } else {
    assert(operation === 'remove', '分类操作无效');
    assert(!target.hasChildren && !target.hasSamples, '请先移除子分类或调整关联样品');
    nodes.splice(nodes.findIndex(node => node.id === id), 1);
  }
  state.categoryNodes = nodes;
  const updated = categoryCatalog(state);
  // Archived records retain the path at the time they were archived. Active type and sample
  // records keep their stable identity while the denormalized path follows a renamed ancestor.
  for (const record of [...state.samples.filter(sample => !sample.deleted), ...state.types]) {
    const previous = selectedCategory(rows, record);
    if (!previous) continue;
    record.categoryId = previous.id;
    const currentNode = updated.find(node => node.id === previous.id);
    if (currentNode) record.category = currentNode.path;
  }
  const after = updated.find(node => node.id === objectId)?.path.join(' / ') || '';
  const action = ({ add: '新增分类', rename: '重命名分类', remove: '删除分类' })[operation];
  log(state, null, action, [before, after].filter(Boolean).join(' → '));
  Object.assign(state.logs[0], { sampleName: after || before, objectKind: 'category', objectId,
    objectName: after || before, changes: [{ field: '分类路径', before, after }] });
  return { id: objectId };
}

// 落库与回包都要完整序列化：解析失败时按数据损坏报错，不能静默变成 undefined
function clone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { throw new Error('本地数据格式异常，请保留数据并联系管理员'); }
}
// 新建规格档案的默认共享范围：档案是仓库内共用资料，新建由买手显式选择「新建规格档案」并在界面说明可见范围
const NEW_TYPE_VISIBILITY = 'public';
// 三态比较器：查重后两侧不会相等，但违反比较器约定换引擎就可能翻车
const byKey = (a, b) => (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0));
// 收货操作标识只留在库内用于对账，对买手与重放返回都无意义
const OPERATION_FIELDS = ['commandId', 'commandBy'];
const stripOperation = (receipt) => {
  if (!receipt) return receipt;
  const copy = { ...receipt };
  OPERATION_FIELDS.forEach((key) => delete copy[key]);
  return copy;
};
const now = () => {
  const date = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
const numberPrefixes = state => ({ sample: 'SY', type: 'YP', ...state.numberPrefixes });
function issueNumber(state, kind) {
  const prefix = numberPrefixes(state)[kind];
  const month = kind === 'type' ? '-' + now().slice(0, 7).replace('-', '') : '';
  // Imported labels can have sequence values outside the current allocator.
  const taken = new Set([...state.samples, ...state.types, ...state.units, ...state.shelves].flatMap(row => [row.id, row.code]));
  let id, code;
  do {
    id = key(state, kind);
    code = prefix + month + '-' + state.sequence;
  } while (taken.has(id) || taken.has(code));
  return { id, code };
}
function key(s, prefix) { s.sequence += 1; return `${prefix}-${s.sequence}`; }
function parcel(s, carrier, trackingNo) {
  carrier = text(carrier); trackingNo = text(trackingNo).replace(/\s/g, '').toUpperCase();
  assert(carrier && trackingNo, '请填写快递公司和运单号');
  let p = s.parcels.find((v) => v.carrier === carrier && v.trackingNo === trackingNo);
  if (!p) { p = { id: key(s, 'parcel'), carrier, trackingNo }; s.parcels.push(p); }
  return p;
}
function mintUnit(s, sample, fields) {
  const type = s.types.find(item => item.id === sample.typeId);
  type.nextUnit += 1;
  const code = type.code + '-' + String(type.nextUnit).padStart(5, '0');
  const unit = { id: key(s, 'unit'), code, typeId: type.id, sampleId: sample.id, ...fields };
  s.units.push(unit);
  return unit;
}
function mint(s, sample, receipt) {
  for (let i = 0; i < Number(receipt.quantity); i += 1) {
    mintUnit(s, sample, { shelfId: receipt.shelfId, status: 'stored', receivedAt: receipt.receivedAt });
  }
}
function onsiteOperationId(sampleId, command) {
  return `onsite:${sampleId}:${command}`;
}
function onsitePhase(sample) {
  const workflow = sample?.onsiteWorkflow;
  if (!workflow) return null;
  if (workflow.stock) return 'stocked';
  if (!workflow.receipt) return 'awaitingReceipt';
  return workflow.receipt.reviewReason ? 'needsReview' : 'awaitingStock';
}
function onsiteQuantity(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 10000;
}
function validOnsiteWorkflow(sample, state) {
  const workflow = sample.onsiteWorkflow;
  if (workflow === undefined) return true;
  if (!workflow || sample.deliveryMode !== 'onsite' || !onsiteMatch(workflow.releaseId, ONSITE_DIGEST) ||
      !onsiteMatch(workflow.currentNodeId, ONSITE_NODE) || !Number.isSafeInteger(workflow.revision) || workflow.revision < 1) return false;
  const { receipt, stock } = workflow;
  const factValid = fact => fact && text(fact.id) && text(fact.actor) && text(fact.at) &&
    state.users.some(member => member.id === fact.actorId) && onsiteMatch(fact.requestId, ONSITE_REQUEST) &&
    onsiteMatch(fact.digest, ONSITE_DIGEST) && Number.isSafeInteger(fact.revision) && fact.revision >= 2 && fact.revision <= workflow.revision;
  if (receipt !== undefined && (!factValid(receipt) || (receipt.quantity === null ? !receipt.reviewReason : !onsiteQuantity(receipt.quantity)) ||
      (!receipt.reviewReason && receipt.quantity !== sample.quantity))) return false;
  return stock === undefined || Boolean(factValid(stock) && receipt && !receipt.reviewReason &&
    stock.revision > receipt.revision && stock.quantity === receipt.quantity &&
    state.shelves.some(shelf => shelf.id === stock.shelfId) && text(stock.shelfName));
}
function onsiteProgress(sample, currentStockQuantity) {
  const { receipt, stock } = sample.onsiteWorkflow;
  const phase = onsitePhase(sample);
  const history = [];
  if (receipt) {
    const { id, quantity, actor, at, reviewReason } = receipt;
    history.push({ id, command: 'registerOnsiteReceipt', quantity, actor, at, ...(reviewReason ? { reviewReason } : {}) });
  }
  if (stock) {
    const { id, quantity, actor, at, shelfId, shelfName } = stock;
    history.push({ id, command: 'confirmOnsiteStock', quantity, actor, at, shelfId, shelfName });
  }
  return { phase, label: ONSITE_LABELS[phase], receivedQuantity: receipt?.quantity ?? null,
    stockedQuantity: stock?.quantity ?? 0, currentStockQuantity, history,
    ...(receipt?.reviewReason ? { reviewReason: receipt.reviewReason } : {}) };
}
function onsiteAssert(condition, code, message) {
  if (!condition) throw Object.assign(new Error(message), { onsiteCode: `ONSITE_${code}` });
}
function onsiteAdminSample(state, sampleId) {
  const member = state.users.find(user => user.id === state.userId && user.active && user.role === 'admin');
  const sample = state.samples.find(row => row.id === sampleId);
  onsiteAssert(member && sample?.onsiteWorkflow, 'ACCESS', '当前批次或操作不可访问。');
  return { member, sample };
}
function onsiteResult(fact, slot, status, operationId) {
  const phase = slot === 'stock' ? 'stocked' : fact.reviewReason ? 'needsReview' : 'awaitingStock';
  return { status, operationId, factId: fact.id, quantity: fact.quantity, revision: fact.revision, phase };
}
function findOnsiteResult(state, input) {
  const { sample, member } = onsiteAdminSample(state, input.sampleId);
  const command = Object.keys(ONSITE_COMMANDS).find(name => onsiteOperationId(sample.id, name) === input.operationId);
  onsiteAssert(command && onsiteMatch(input.requestId, ONSITE_REQUEST) &&
    (input.digest === undefined || onsiteMatch(input.digest, ONSITE_DIGEST)),
  'INVALID', '现场办理参数无效。');
  const target = ONSITE_COMMANDS[command];
  const workflow = sample.onsiteWorkflow;
  const previous = [workflow.receipt, workflow.stock].find(fact => fact?.actorId === member.id && fact.requestId === input.requestId);
  if (previous) {
    onsiteAssert(previous === workflow[target] && (input.digest === undefined || previous.digest === input.digest),
      'CONFLICT', '操作编号已用于其他办理内容。');
    return onsiteResult(previous, target, 'replayed', input.operationId);
  }
  return workflow[target] ? onsiteResult(workflow[target], target, 'alreadyApplied', input.operationId) : null;
}
function applyOnsiteAction(state, input) {
  const { sample, member } = onsiteAdminSample(state, input.sampleId);
  const workflow = sample.onsiteWorkflow;
  const receiptAction = input.command === 'registerOnsiteReceipt';
  onsiteAssert(!sample.deleted, 'ACCESS', '已归档批次不可办理。');
  onsiteAssert(workflow.releaseId === input.releaseId && workflow.currentNodeId === input.nodeId &&
    workflow.revision === input.expectedRevision && onsitePhase(sample) === (receiptAction ? 'awaitingReceipt' : 'awaitingStock'),
  'CONFLICT', '批次或可办操作已变化，请刷新后核对。');
  onsiteAssert(onsiteMatch(input.nextNodeId, ONSITE_NODE) && (!receiptAction || onsiteMatch(input.reviewNodeId, ONSITE_NODE)),
  'INVALID', '现场办理去向无效。');
  const values = input.values || {};
  const note = values.note === undefined ? '' : values.note;
  onsiteAssert(typeof note === 'string' && note.length <= 500, 'INVALID', '办理备注最多 500 字。');
  const fields = { actorId: member.id, actor: member.name, at: now(), requestId: input.requestId, digest: input.digest,
    revision: workflow.revision + 1, ...(note ? { note } : {}) };

  if (receiptAction) {
    const { receivedQuantity, receiptDecision } = values;
    onsiteAssert(['verified', 'partial', 'unknown'].includes(receiptDecision), 'INVALID', '请选择收样核对结果。');
    onsiteAssert(receivedQuantity === undefined ? receiptDecision !== 'verified' : onsiteQuantity(receivedQuantity),
      'INVALID', '实收数量应为 0 至 10000 的整数。');
    const quantity = receivedQuantity ?? null;
    const reviewReason = receiptDecision === 'partial' ? '部分合格' : receiptDecision === 'unknown' ? '数量待核对' :
      quantity !== sample.quantity ? '实收与申报不符' : '';
    const fact = { id: key(state, 'onsite-receipt'), quantity, ...fields, ...(reviewReason ? { reviewReason } : {}) };
    workflow.receipt = fact;
    workflow.currentNodeId = reviewReason ? input.reviewNodeId : input.nextNodeId;
    workflow.revision = fact.revision;
    log(state, sample, '登记现场收样', reviewReason || `实收 ${quantity} 件`);
    return onsiteResult(fact, 'receipt', 'applied', input.operationId);
  }

  const { stockQuantity, shelfId } = values;
  const shelf = state.shelves.find(row => row.id === shelfId && !row.deleted);
  onsiteAssert(onsiteQuantity(stockQuantity) && stockQuantity === workflow.receipt.quantity && stockQuantity > 0 && shelf,
    'INVALID', '请按已核对实收量确认，并选择有效货位。');
  const fact = { id: key(state, 'onsite-stock'), quantity: stockQuantity, shelfId: shelf.id, shelfName: shelf.name, ...fields };
  mint(state, sample, { quantity: fact.quantity, shelfId: fact.shelfId, receivedAt: workflow.receipt.at });
  workflow.stock = fact;
  workflow.currentNodeId = input.nextNodeId;
  workflow.revision = fact.revision;
  log(state, sample, '确认现场入库', `入库 ${fact.quantity} 件，货位 ${fact.shelfName}`);
  return onsiteResult(fact, 'stock', 'applied', input.operationId);
}
const unitLabels = { stored: '在库', consumed: '已领用', returned: '已退样', scrapped: '已报废',
  pendingShelf: '待上架', quarantined: '隔离待处置', voided: '已冲销' };
function validateArrivals(s) {
  const arrivals = s.arrivals || [];
  const seen = new Set();
  for (const arrival of arrivals) {
    assert(!seen.has(arrival.id) && s.samples.some(item => item.id === arrival.sampleId)
      && s.parcels.some(item => item.id === arrival.parcelId), '后补批次引用无效');
    seen.add(arrival.id);
  }
  for (const unit of s.units) {
    if (!unit.arrivalId) {
      assert(['stored', 'consumed', 'returned', 'scrapped'].includes(unit.status)
        && s.shelves.some(item => item.id === unit.shelfId), '本地单件库位无效');
      continue;
    }
    assert(arrivals.some(item => item.id === unit.arrivalId && item.sampleId === unit.sampleId)
      && ['replacement', 'excess'].includes(unit.arrivalKind), '后补单件引用无效');
    const hasShelf = s.shelves.some(item => item.id === unit.shelfId);
    const validStatuses = unit.arrivalKind === 'replacement'
      ? ['pendingShelf', 'stored', 'consumed', 'returned', 'scrapped', 'voided']
      : ['quarantined', 'voided'];
    const requiresShelf = ['stored', 'consumed', 'returned', 'scrapped'].includes(unit.status);
    assert(validStatuses.includes(unit.status) && (!requiresShelf || hasShelf), '后补单件库位或状态无效');
    assert(unit.status !== 'voided' || unit.correction?.reason, '冲销必须保留原因');
  }
}
// A SQL-authorized read can contain a partial roster and a custom role whose
// permitted samples are neither all warehouse rows nor only its own submissions.
const readGrants = new WeakMap();
function bindReadPrincipal(state, member, principal) {
  const roles = principal.roleIds;
  member.role = roles.includes('super_admin') || roles.includes('warehouse_manager')
    ? 'admin' : roles.includes('internal_buyer') ? 'internalBuyer' : 'buyer';
  readGrants.set(member, { samples: new Set(principal.scopeIds ?? state.samples.map(sample => sample.id)),
    update: principal.permissions.includes('sample:record:update') });
}

function validateState(s) {
  const unique = (rows) => rows.every((v) => v && text(v.id)) && new Set(rows.map((v) => v.id)).size === rows.length;
  assert(['users', 'samples', 'types', 'parcels', 'receipts', 'units', 'exceptions', 'logs', 'shelves'].every((k) => unique(s[k])), '本地数据主键无效或重复');
  assert(Number.isSafeInteger(s.sequence) && Number.isSafeInteger(s.logSequence) && s.commands && typeof s.commands === 'object', '本地序号无效');
  assert(s.users.every((u) => ['buyer', 'internalBuyer', 'admin'].includes(u.role) && typeof u.active === 'boolean') && (s.users.some((u) => u.active && u.role === 'admin') || s.users.some(u => u.id === s.userId && readGrants.has(u))) && s.users.some((u) => u.id === s.userId), '本地人员数据无效');
  const has = (rows, id) => rows.some((v) => v.id === id);
  assert(s.types.every((t) => text(t.code) && Number.isSafeInteger(t.nextUnit) && t.nextUnit >= 0) && new Set(s.types.map((t) => t.code)).size === s.types.length, '本地类型编号无效');
  // 规格档案的归档／可见范围／规格是可选字段：历史档案缺字段仍按公开、未归档、规格未登记处理
  assert(s.types.every((t) => (t.spec === undefined || typeof t.spec === 'string') &&
    (t.archived === undefined || typeof t.archived === 'boolean') &&
    (t.visibility === undefined || t.visibility === 'public' || t.visibility === 'private') &&
    (t.ownerId === undefined || t.ownerId === null || text(t.ownerId)) &&
    (t.category === undefined || (Array.isArray(t.category) && t.category.every(name => typeof name === 'string')))), '本地规格档案字段无效');
  assert(s.samples.every((v) => text(v.code) && int(v.quantity) && Object.prototype.hasOwnProperty.call(STATUSES, v.status) && typeof v.settled === 'boolean' && has(s.types, v.typeId) && (v.deliveryMode === 'onsite' ? v.status === 'onsite' && !v.parcelId && !v.carrier && !v.trackingNo : v.status !== 'onsite' && has(s.parcels, v.parcelId)) && has(s.users, v.ownerId) && has(s.users, v.submitterId) && Array.isArray(v.category)), '本地样品引用无效');
  assert(new Set(s.samples.map((v) => v.code)).size === s.samples.length, '本地寄样编号重复');
  assert(s.samples.every(sample => validOnsiteWorkflow(sample, s)), '现场办理记录无效');
  assert(s.receipts.every((r) => int(r.quantity) && has(s.samples, r.sampleId) && has(s.shelves, r.shelfId)), '本地收货引用无效');
  assert(s.units.every((v) => text(v.code) && Object.prototype.hasOwnProperty.call(unitLabels, v.status) && has(s.samples, v.sampleId) && has(s.types, v.typeId) && s.samples.find((r) => r.id === v.sampleId).typeId === v.typeId) && new Set(s.units.map((v) => v.code)).size === s.units.length, '本地单件引用无效');
  assert(s.exceptions.every((e) => ['open', 'resolved'].includes(e.status) && has(s.users, e.assigneeId) && (has(s.parcels, e.parcelId) || (!e.parcelId && s.samples.some(v => v.id === e.sampleId && v.deliveryMode === 'onsite'))) && (!e.sampleId || has(s.samples, e.sampleId))), '本地异常引用无效');
  assert(s.parcels.every((p) => text(p.carrier) && text(p.trackingNo)), '本地包裹数据无效');
  if (s.categoryNodes !== undefined) categoryCatalog(s);
  validateArrivals(s);
  return s;
}
function current(s) { const u = s.users.find((v) => v.id === s.userId); assert(u && u.active, '当前身份已停用'); return u; }
function admin(s) { assert(current(s).role === 'admin', '仅管理员可操作'); }
function canReadSample(sample, viewer) {
  if (!sample || !viewer?.active) return false;
  const scoped = readGrants.get(viewer)?.samples;
  if (scoped) return scoped.has(sample.id) && (viewer.role === 'admin' || !sample.deleted);
  if (viewer.role === 'admin') return true;
  return !sample.deleted && (viewer.role === 'internalBuyer' || sample.submitterId === viewer.id);
}
function scopedReadState(state) {
  const viewer = current(state);
  if (viewer.role === 'admin') return state;
  const samples = state.samples.filter(sample => canReadSample(sample, viewer));
  const visible = new Set(samples.map(sample => sample.id));
  const belongs = row => visible.has(row.sampleId);
  return { ...state, samples, units: state.units.filter(belongs), receipts: state.receipts.filter(belongs),
    arrivals: (state.arrivals || []).filter(belongs), exceptions: state.exceptions.filter(exception =>
      belongs(exception) || (viewer.role === 'internalBuyer' && !exception.sampleId && exception.assigneeId === viewer.id)) };
}
function row(s, id) { const v = s.samples.find((r) => r.id === id); assert(canReadSample(v, current(s)), '样品不存在或不可访问'); return v; }
function editable(s, v) { assert(own(s, v), '无样品操作权限'); }
function log(s, sample, action, detail, parcelId, objectFields) {
  const u = current(s);
  s.logSequence += 1;
  const event = {
    id: `log-${s.logSequence}`, sampleId: sample?.id || '', sampleName: sample?.name || '',
    sampleCode: sample?.code || '', parcelId: parcelId || sample?.parcelId || '',
    actorId: u.id, actor: u.name, actorRole: u.role, action, detail, time: now(), ...objectFields,
  };
  s.logs.unshift(event);
  return event;
}

const CHANGE_FIELDS = {
  name: '样品名称', brand: '品牌', category: '分类', spec: '规格', quantity: '寄样数量',
  supplier: '厂家', description: '说明', sellingPoints: '卖点', carrier: '快递公司',
  trackingNo: '运单号', cost: '成本', contact: '供货联系方式',
};
function sheetChanges(before, after) {
  if (before?.name === after?.name && before?.fileId === after?.fileId && before?.visibility === after?.visibility) return [];
  const label = sheet => !sheet ? '' : sheet.visibility === 'public' ? '公开规格表' : '保密原件';
  const replaced = before && after && (before.fileId !== after.fileId || before.name !== after.name);
  const restricted = [before, after].some(sheet => sheet && sheet.visibility !== 'public');
  return [{ field: '商品信息表', before: label(before), after: (replaced ? '已替换 · ' : '') + label(after),
    ...(restricted ? { sensitive: true, privateSheet: true } : {}) }];
}
function sampleChanges(before, after) {
  const changes = sheetChanges(before.sheet, after.sheet);
  for (const [key, field] of Object.entries(CHANGE_FIELDS)) {
    const format = (v) => Array.isArray(v) ? v.join(' / ') : String(v ?? '');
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

function projectLogs(s, rows) {
  const viewer = current(s);
  const samples = new Map(s.samples.map((item) => [item.id,item]));
  return rows.map((row) => {
    const copy = { ...row };
    delete copy.scanRequestId;
    const sample = samples.get(row.sampleId);
    if (sample) {
      copy.sampleCode = row.sampleCode || sample.code;
      copy.archived = Boolean(sample.deleted);
    }
    if (row.changes) copy.changes = row.changes.filter(change =>
      (!change.sensitive || mayViewSensitive(s, viewer)) && (!change.privateSheet || viewer.role === 'admin'));
    return copy;
  });
}
function received(s, v) { return s.receipts.filter((r) => r.sampleId === v.id).reduce((n, r) => n + Number(r.quantity), 0); }
function remaining(s, v) { return v.settled ? 0 : Math.max(0, v.quantity - received(s, v)); }
function own(s, v) { return current(s).role === 'admin' || (!v.handoverPending && v.ownerId === current(s).id && v.submitterId === current(s).id); }
function canShip(s, sample) {
  const user = current(s);
  if (sample.status !== 'pending') return false;
  if (user.role === 'admin') return true;
  return !sample.deleted && !sample.handoverPending && sample.ownerId === user.id &&
    (sample.submitterId === user.id || user.role === 'internalBuyer');
}
function canTakeDuty(user, sample) {
  return user?.active && (user.role === 'admin' || user.role === 'internalBuyer' || (sample && canReadSample(sample, user)));
}
// 共享依据只认档案上明确写出的可见范围：历史档案缺 visibility 时不得默认公开
function typeShared(s, t, user) {
  if (!t) return false;
  const viewer = user || current(s);
  if (viewer.role === 'admin') return true;
  if (t.ownerId === viewer.id) return true;
  return viewer.role === 'internalBuyer' && t.visibility === 'public';
}
// 查阅资格在共享依据之外，还包括本人既有寄样所属的档案：历史归属与扫码照常，但不因此获得新选资格
function typeVisible(s, t, user) {
  if (typeShared(s, t, user)) return true;
  if (!t) return false;
  const viewer = user || current(s);
  return s.samples.some((v) => v.typeId === t.id && canReadSample(v, viewer) && v.submitterId === viewer.id);
}
// 归档只关掉「新寄样选用」：原寄样、扫码与库存归属继续按原档案办理
function typeSelectable(s, t, user) { return typeShared(s, t, user) && !t.archived; }
// 档案分类优先取档案自存的分类；历史档案只由有权查阅的在办寄样推导，归档寄样不贡献档案资料
function typeCategory(s, t, user) {
  if (Array.isArray(t.category) && t.category.length) return t.category.join(' / ');
  const viewer = user || current(s);

  const counts = new Map();
  for (const sample of s.samples) {
    if (sample.typeId !== t.id || sample.deleted) continue;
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
function exceptionView(s, e) {
  const u = s.users.find((v) => v.id === e.assigneeId);
  return { ...clone(e), assigneeName: e.handoverPending ? '待指派' : u ? u.name : '', notes: clone(e.notes || []) };
}
function arrivalSummary(s, sample, availableQty) {
  const late = s.units.filter(unit => unit.sampleId === sample.id && unit.arrivalId && unit.status !== 'voided');
  const close = sample.shortCloseSnapshot;
  return {
    declaredQty: sample.quantity,
    actualArrivalQty: received(s, sample) + late.length,
    closedShortageQty: close?.shortage ?? null,
    unfilledQty: close ? Math.max(0, close.shortage - late.filter(unit => unit.arrivalKind === 'replacement').length) : null,
    excessPendingQty: late.filter(unit => unit.arrivalKind === 'excess' && unit.status === 'quarantined').length,
    availableQty,
  };
}
function unitView(s, sample, unit) {
  const copy = { ...unit };
  if (!own(s, sample)) {
    delete copy.reason;
    delete copy.destination;
    delete copy.correction;
  }
  return copy;
}
const hasSensitiveGrant = user => user?.active === true && user.role === 'admin' && user.sensitiveView === true;
function mayViewSensitive(state, user) {
  return !state.sensitiveLocked && hasSensitiveGrant(user);
}
function presentedUser(state, user) {
  return user.sensitiveView === true && !mayViewSensitive(state, user) ? { ...user, sensitiveView: false } : user;
}
function stripSensitiveResult(value) {
  if (Array.isArray(value)) return value.filter(item => item?.sensitive !== true).map(stripSensitiveResult);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, field]) => !['cost', 'contact'].includes(key) && !(key === 'sheet' && field?.visibility !== 'public'))
    .map(([key, field]) => [key, ['sensitiveView', 'sensitiveVisible'].includes(key) ? false : stripSensitiveResult(field)]));
}
// 档案标识与带档案编号前缀的单件编号按同一查阅资格脱敏：读出口（寄样视图、货架扫码）共用这一处规则
function batchTypeReadable(s, sample, viewer) {
  return canReadSample(sample, viewer) && (sample.submitterId === viewer.id || typeShared(s, s.types.find(type => type.id === sample.typeId), viewer));
}
function sheetName(name) {
  return typeof name === 'string' && name.length <= 100 &&
    !/[\/\\\x00-\x1f\x7f]/.test(name) && /\.(pdf|xlsx?)$/i.test(name) && name.trim() === name;
}
function changeSheet(sample, change, reviewer) {
  if (change === undefined) return;
  assert(change && typeof change === 'object', '信息表操作无效');
  const previous = sample.sheet;
  assert(!previous || previous.visibility === 'public' || reviewer, '已有保密信息表，请由管理员维护');
  if (change.op === 'remove') { delete sample.sheet; return; }
  assert(['admin', 'public'].includes(change.visibility), '请选择信息表可见范围');
  assert(reviewer || change.visibility === 'admin', '公开信息表须经管理员核对');
  if (change.op === 'visibility') {
    assert(reviewer && previous, '仅管理员可修改现有信息表可见范围');
    sample.sheet = { ...previous, visibility: change.visibility };
    return;
  }
  assert(change.op === 'replace' && sheetName(change.name) && typeof change.fileId === 'string' && change.fileId, '信息表文件无效');
  sample.sheet = { name: change.name, fileId: change.fileId, visibility: change.visibility };
}
function view(s, v) {
  const u = current(s); const sensitive = mayViewSensitive(s, u); const logistics = own(s, v);
  const copy = clone(v); const t = s.types.find((a) => a.id === v.typeId);
  delete copy.onsiteWorkflow;
  // 档案标识也是可见字段：无权查阅该档案时，寄样视图不代为透露档案关联 ID 与编号
  if (copy.sheet) {
    if ((u.role === 'admin' && sensitive) || copy.sheet.visibility === 'public') delete copy.sheet.fileId;
    else delete copy.sheet;
  }
  const typeReadable = batchTypeReadable(s, v, u);
  copy.typeCode = typeReadable ? t.code : '';
  copy.typeId = typeReadable ? v.typeId : '';
  copy.typeReadable = typeReadable;
  copy.ownerName = v.handoverPending ? '待指派' : s.users.find((a) => a.id === v.ownerId).name;
  copy.submitterName = s.users.find((a) => a.id === v.submitterId).name;
  copy.statusLabel = STATUSES[v.status]; copy.statusTheme = { onsite: 'warning', pending: 'warning', transit: 'primary', stored: 'success' }[v.status];
  const allowUpdate = readGrants.get(u)?.update !== false;
  copy.canShip = allowUpdate && canShip(s, v); copy.canEdit = allowUpdate && own(s, v);
  copy.canReceive = allowUpdate && u.role === 'admin' && v.status === 'transit' && !v.settled;
  copy.sensitiveVisible = sensitive; copy.logisticsVisible = logistics && v.deliveryMode !== 'onsite';
  copy.receivedQuantity = received(s, v); copy.remainingQuantity = remaining(s, v); copy.receivableQuantity = copy.remainingQuantity; copy.historicalGap = v.quantity - copy.receivedQuantity;
  copy.units = s.units.filter((a) => a.sampleId === v.id).map((a) => ({ ...unitView(s, v, a), ...(typeReadable ? {} : { typeId: '', code: '' }), shelfName: (s.shelves.find((b) => b.id === a.shelfId) || {}).name || '', statusLabel: unitLabels[a.status] }));
  copy.stockQuantity = copy.units.filter((a) => a.status === 'stored').length;
  copy.arrivalSummary = arrivalSummary(s, v, copy.stockQuantity);
  if (!logistics) {
    delete copy.shortCloseSnapshot;
    delete copy.shortCloseReason;
  }
  copy.arrivals = logistics ? (s.arrivals || []).filter(item => item.sampleId === v.id)
    .map(({ id, parcelId, evidenceRef, receivedAt, quantity }) => ({
      id, parcel: s.parcels.find(item => item.id === parcelId), evidenceRef, receivedAt, quantity,
    })) : [];
  copy.receipts = clone(s.receipts.filter((a) => a.sampleId === v.id));
  copy.exceptions = s.exceptions.filter((a) => a.sampleId === v.id && (logistics || (a.assigneeId === u.id && !a.handoverPending))).map((a) => { const e = exceptionView(s, a); if (!logistics) delete e.parcelId; return e; });
  copy.shelfName = v.receipt ? (s.shelves.find((a) => a.id === v.receipt.shelfId) || {}).name || '待分配' : '待分配';
  copy.icon = { 家居生活: 'shop', 食品饮料: 'gift', 个护美妆: 'heart' }[v.category[0]] || 'image'; copy.color = { 家居生活: 'blue', 食品饮料: 'orange', 个护美妆: 'green' }[v.category[0]] || 'blue';
  if (!sensitive) { delete copy.cost; delete copy.contact; }
  if (copy.logisticsVisible) copy.parcel = clone(s.parcels.find((a) => a.id === v.parcelId));
  else { if (!copy.canShip) { delete copy.carrier; delete copy.trackingNo; } delete copy.parcelId; copy.receipts = []; if (copy.receipt) copy.receipt = { ...copy.receipt, note: '' }; }
  // view() 是唯一读出口，两个分支之后统一剔除，首次返回与 commands 重放返回因此逐字节一致
  copy.receipts = copy.receipts.map(stripOperation);
  if (copy.receipt) copy.receipt = stripOperation(copy.receipt);
  copy.nextAction = v.status === 'onsite' ? '待管理员收样' : v.status === 'pending' ? `待 ${copy.ownerName} 寄出` : (v.settled ? '核收已结算' : '待管理员核收');
  if (v.onsiteWorkflow && canReadSample(v, u)) {
    const progress = onsiteProgress(v, copy.stockQuantity);
    copy.onsiteProgress = progress;
    copy.statusLabel = copy.nextAction = progress.label;
    copy.receivedQuantity = progress.receivedQuantity ?? 0;
    copy.historicalGap = v.quantity - copy.receivedQuantity;
    copy.remainingQuantity = copy.receivableQuantity = progress.phase === 'awaitingReceipt' ? v.quantity : 0;
    copy.arrivalSummary.actualArrivalQty = progress.receivedQuantity ?? 0;
    if (progress.phase === 'stocked') {
      copy.status = 'stored';
      copy.statusTheme = 'success';
      copy.settled = true;
      copy.shelfName = v.onsiteWorkflow.stock.shelfName;
    }
  }
  return copy;
}
function tasks(s) {
  const all = []; const admins = s.users.filter((v) => v.active && v.role === 'admin'); const receiving = admins[0];
  s.samples.forEach((v) => {
    if (v.deliveryMode === 'onsite' && v.deleted) return;
    const phase = onsitePhase(v);
    if (phase) {
      if (phase !== 'stocked' && receiving) all.push({ id: `task-${v.id}`, kind: 'onsite', sampleId: v.id, parcelId: '',
        title: v.name, reason: ONSITE_LABELS[phase], assigneeId: receiving.id, assigneeName: receiving.name });
      return;
    }
    if (v.status === 'pending' || !v.settled) {
      const assigned = v.status === 'pending' && !v.deleted && !v.handoverPending ? s.users.find((a) => a.id === v.ownerId) : receiving;
      if (!assigned) return;
      all.push({ id: `task-${v.id}`, kind: v.status === 'onsite' ? 'onsite' : v.status === 'pending' ? 'ship' : 'receive', sampleId: v.id, parcelId: v.parcelId, title: v.name, reason: (v.deleted ? '归档后由管理员接管 · ' : '') + (v.status === 'onsite' ? '待管理员收样' : v.status === 'pending' ? '待寄出' : `待核收 ${remaining(s, v)} 件`), assigneeId: assigned.id, assigneeName: assigned.name });
    }
  });
  s.exceptions.filter((e) => e.status === 'open').forEach((e) => { const archived = e.sampleId && s.samples.some((v) => v.id === e.sampleId && v.deleted); const assigned = archived || e.handoverPending ? receiving : s.users.find((a) => a.id === e.assigneeId); if (!assigned) return; all.push({ id: `task-${e.id}`, kind: e.sampleId ? 'exception' : 'unclaimed', sampleId: e.sampleId || '', parcelId: e.parcelId, exceptionId: e.id, title: e.kind === 'unclaimed' ? '待认领包裹' : '样品异常', reason: (archived ? '归档后由管理员接管 · ' : '') + e.note, assigneeId: assigned.id, assigneeName: assigned.name }); });
  return all.filter((v) => current(s).role === 'admin' || v.assigneeId === current(s).id).map((v) => { if (current(s).role !== 'admin' && v.sampleId && !s.samples.some((r) => r.id === v.sampleId && own(s, r))) { const copy = { ...v }; delete copy.parcelId; return copy; } return v; });
}
function shelfUsage(state, shelf) {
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
function maintainShelf(state, command) {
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
      if (receipt.shelfId === id && !receipt.shelfName) receipt.shelfName = before;
    }
    if (operation === 'rename') shelf.name = text(name);
    else {
      assert(operation === 'remove', '货架操作无效');
      const usage = shelfUsage(state, shelf);
      assert(!usage.count && !usage.stockQuantity, '仍有关联样品或在库实物，无法删除货架');
      shelf.deleted = true;
    }
  }
  const after = shelf.deleted ? '' : shelf.name;
  const action = ({ add: '新增货架', rename: '重命名货架', remove: '删除货架' })[operation];
  log(state, null, action, [before, after].filter(Boolean).join(' → '));
  Object.assign(state.logs[0], { sampleName: after || before, objectKind: 'shelf', objectId: shelf.id,
    objectName: after || before, changes: [{ field: '货架名称', before, after }] });
  return { id: shelf.id };
}
function snapshot(state) {
  const s = scopedReadState(state);
  const u = current(s); const samples = s.samples.filter((v) => !v.deleted).map((v) => view(s, v));
  const archivedSamples = u.role === 'admin' ? s.samples.filter(v => v.deleted).map(v => view(s, v)) : [];
  const grouped = new Map();
  for (const sample of [...samples, ...archivedSamples]) {
    if (!sample.typeId) continue;
    if (!grouped.has(sample.typeId)) grouped.set(sample.typeId, []);
    grouped.get(sample.typeId).push(sample.id);
  }
  const batchGroups = Array.from(grouped, ([typeId, batchIds]) => ({ typeId, batchIds }));
  const permittedParcels = s.parcels.filter((p) => u.role === 'admin' || s.samples.some((v) => v.parcelId === p.id && own(s, v) && !v.deleted) || s.exceptions.some((e) => e.kind === 'unclaimed' && e.parcelId === p.id && e.assigneeId === u.id && !e.handoverPending && (!e.sampleId || s.samples.some((r) => r.id === e.sampleId && !r.deleted))));
  const categoryNodes = categoryChoices(s);
  const categories = categoryNodes.filter(node => !node.parentId).map(root => ({
    name: root.name, children: categoryNodes.filter(node => node.parentId === root.id).map(node => node.name),
  }));
  const sensitivePolicy = u.role === 'admin' ? { locked: Boolean(s.sensitiveLocked), canRestore: hasSensitiveGrant(u) } : undefined;
  return clone({ user: presentedUser(s, u), presentationMode: s.presentationMode === true, sensitivePolicy, numberPrefixes: u.role === 'admin' ? numberPrefixes(s) : undefined, users: (u.role === 'admin' ? s.users : [u]).map(user => presentedUser(s, user)), categories, categoryNodes, samples, archivedSamples, batchGroups, types: s.types.filter((t) => typeVisible(s, t, u)).map((t) => ({ ...t, spec: t.spec || '', archived: Boolean(t.archived), visibility: t.visibility === 'public' ? 'public' : 'private', shared: typeShared(s, t, u), category: typeCategory(s, t, u), selectable: typeSelectable(s, t, u), stockQuantity: s.units.filter((v) => v.typeId === t.id && v.status === 'stored').length })), parcels: permittedParcels.map((p) => ({ ...p, sampleIds: s.samples.filter((v) => v.parcelId === p.id && (u.role === 'admin' || (!v.deleted && own(s, v)))).map((v) => v.id) })), tasks: tasks(s), unclaimedExceptions: s.exceptions.filter((e) => e.kind === 'unclaimed' && (u.role === 'admin' || (e.assigneeId === u.id && !e.handoverPending && (!e.sampleId || s.samples.some((r) => r.id === e.sampleId && !r.deleted))))).map((e) => exceptionView(s, e)), shelves: s.shelves.filter(shelf => !shelf.deleted).map(shelf => shelfUsage(s, shelf)), counts: { total: samples.length, pending: samples.filter((v) => v.status === 'pending').length, transit: samples.filter((v) => v.status === 'transit').length, stored: samples.filter((v) => v.status === 'stored').length, mine: samples.filter((v) => v.ownerId === u.id).length, stock: s.units.filter((v) => v.status === 'stored').length }, logs: projectLogs(s, s.logs.filter((l) => u.role === 'admin' || s.samples.some((v) => v.id === l.sampleId && !v.deleted && own(s, v)))) });
}
function newException(s, sample, fields, parcelId) {
  assert(['quantity', 'damaged', 'wrong', 'other', 'unclaimed'].includes(fields.kind), '异常类型无效');
  assert(text(fields.note), '请填写异常说明');
  const assigneeId = fields.assigneeId || (sample && sample.ownerId) || current(s).id;
  assert(canTakeDuty(s.users.find(u => u.id === assigneeId), sample), '请选择可查看此事项的有效负责人');
  const e = { id: key(s, 'exception'), sampleId: sample ? sample.id : '', parcelId: parcelId || sample.parcelId, kind: fields.kind, note: text(fields.note), assigneeId, status: 'open', createdAt: now(), notes: [] };
  s.exceptions.push(e); log(s, sample, '登记异常', e.note, e.parcelId); return e;
}
function resolveWarehouseCode(state, code) {
  const s = scopedReadState(state);
  current(s); code = text(code).replace(/^SENCHE:(SAMPLE|SHELF|TYPE|UNIT):/, '');
  const v = s.samples.find((a) => a.code === code || a.id === code); const unit = s.units.find((a) => a.code === code || a.id === code);
  if (unit) {
    const source = s.samples.find((a) => a.id === unit.sampleId); const readerForUnit = current(s);
    if (source.deleted && readerForUnit.role !== 'admin') return null;
    // 单件扫码与寄样视图、货架扫码同一规则：无权查阅档案时不带出档案标识与带前缀的单件编号
    const hidden = !batchTypeReadable(s, source, readerForUnit);
    return { kind: 'unit', sampleId: source.id, unitId: unit.id, units: clone([{ ...unitView(s, source, unit), code: hidden ? '' : unit.code, typeId: hidden ? '' : unit.typeId }]) };
  }
  if (v && code === v.id && (!v.deleted || current(s).role === 'admin')) return { kind: 'sample', sampleId: v.id };
  const t = s.types.find((a) => a.code === code || a.id === code); const shelf = s.shelves.find((a) => a.code === code || a.id === code || code === `senche://shelf/${a.id}`);
  // 私有档案不通过扫码扩大可见范围；归档档案仍按原编号可查，既有寄样、单件与库存归属不变
  if (shelf?.deleted) return { kind: 'deletedShelf' };
  if (t && !typeVisible(s, t)) return null;
  if (!t && !shelf) return v && (!v.deleted || current(s).role === 'admin') ? { kind: 'sample', sampleId: v.id } : null;
  const units = s.units.filter((a) => a.status === 'stored' && (t ? a.typeId === t.id : a.shelfId === shelf.id));
  // 货架视图也按可见字段过滤：无权查阅的档案不借货架扫码带出编号或寄样资料，本人归属仍可查
  const reader = current(s);
  const readable = sample => batchTypeReadable(s, sample, reader);
  const result = { kind: t ? 'type' : 'shelf', units: clone(units.map((a) => {
    // 单件编号带档案编号前缀：与寄样视图同一规则，无权查阅时只留物理归属，不留档案标识
    const hidden = !readable(s.samples.find(sample => sample.id === a.sampleId));
    return { id: a.id, code: hidden ? '' : a.code, typeId: hidden ? '' : a.typeId, shelfId: a.shelfId, status: a.status };
  })), samples: s.samples.filter((a) => (!a.deleted || current(s).role === 'admin') && readable(a) && (t ? a.typeId === t.id : units.some((un) => un.sampleId === a.id))).map((a) => view(s, a)) };
  if (t) { result.typeId = t.id; result.type = { ...t, stockQuantity: units.length }; } else result.shelfId = shelf.id;
  return result;
}
function createWarehouseApi(db, persist) {
function transaction(fn) {
  const original = db();
  const candidate = clone(original);
  const actor = current(candidate);
  const grant = readGrants.get(current(original));
  if (grant) readGrants.set(actor, grant);
  const result = fn(candidate);
  validateState(candidate); persist(candidate);
  return clone(result === undefined ? { success: true } : result);
}
const api = {
  getSnapshot: async () => snapshot(db()),
  applyOnsiteAction: async (input) => {
    onsiteAssert(input && Object.hasOwn(ONSITE_COMMANDS, input.command) &&
      input.operationId === onsiteOperationId(input.sampleId, input.command) && typeof input.digest === 'string',
    'INVALID', '现场办理参数无效。');
    return findOnsiteResult(db(), input) || transaction(state => applyOnsiteAction(state, input));
  },
  getOnsiteActionResult: async (input) => {
    onsiteAssert(input && typeof input.sampleId === 'string', 'INVALID', '现场办理参数无效。');
    return findOnsiteResult(db(), input);
  },
  getSampleSheet: async (id) => {
    const s = db(); const user = current(s);
    const sample = s.samples.find((item) => item.id === id && canReadSample(item, user));
    const sheet = sample && sample.sheet;
    assert(sheet && (mayViewSensitive(s, user) || sheet.visibility === 'public'), '没有可查看的信息表');
    return { name: sheet.name, fileId: sheet.fileId };
  },

  maintainCategory: async command => transaction(s => maintainCategory(s, command)),
  maintainShelf: async command => transaction(s => maintainShelf(s, command)),
  getSample: async (id, options) => {
    const s = db(); const user = current(s);
    const raw = s.samples.find((v) => v.id === id);
    if (!canReadSample(raw, user)) return null;
    if (options?.view === 'detailPage' && s.presentationMode === true) {
      const { name, code, brand, spec, category, sellingPoints } = raw;
      const images = (raw.images || []).filter((_, index) => raw.imageKinds?.[index] === '样品实拍');
      return clone({ presentationMode: true, sample: { name, code, brand, spec, category, sellingPoints,
        images, imageKinds: images.map(() => '样品实拍') } });
    }
    const sample = view(s, raw);
    return clone({ presentationMode: s.presentationMode === true, sample, units: sample.units, exceptions: sample.exceptions, receipts: sample.receipts, logs: own(s, raw) ? projectLogs(s, s.logs.filter((l) => l.sampleId === id)) : [], shelves: s.shelves.filter(shelf => !shelf.deleted), user: presentedUser(s, current(s)) });
  },
  saveSample: async (fields, id) => transaction((s) => {
    let v = id ? row(s, id) : null; if (v) editable(s, v);
    const data = {};
    ['name', 'brand', 'category', 'spec', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'].forEach((k) => { if (fields[k] !== undefined) data[k] = clone(fields[k]); });
    if (mayViewSensitive(s, current(s))) ['cost', 'contact'].forEach((k) => { if (fields[k] !== undefined) data[k] = fields[k]; });
    const images = data.images || v?.images || [];
    if (fields.photoKinds !== undefined) {
      const validKinds = ['', '样品实拍', '包装', '标签', '资质', '检测报告'];
      assert(Array.isArray(fields.photoKinds) && fields.photoKinds.length === images.length &&
        fields.photoKinds.every((kind) => validKinds.includes(kind)), '图片分组无效');
      data.imageKinds = fields.photoKinds.slice();
    } else if (data.images && v?.imageKinds) {
      // 老版本上传/删除照片时没有 photoKinds 意图，按旧图及其出现顺序保留已有分组。
      const labels = new Map();
      v.images.forEach((file, index) => {
        if (!labels.has(file)) labels.set(file, []);
        labels.get(file).push(v.imageKinds[index]);
      });
      data.imageKinds = images.map((file) => labels.get(file)?.shift() || '');
    }
    const category = selectedCategory(categoryCatalog(s), {
      categoryId: fields.categoryId || (fields.category === undefined && v?.categoryId),
      category: fields.category === undefined ? v?.category : fields.category,
    });
    assert(category, '请选择有效分类，原分类可能已删除');
    data.categoryId = category.id;
    data.category = category.path;
    const merged = { ...(v || {}), ...data };
    assert(text(merged.name) && text(merged.supplier), '请填写样品名称和厂家');
    assert(int(merged.quantity), '数量应为1至10000的整数');
    const mode = fields.deliveryMode ?? v?.deliveryMode ?? 'courier';
    assert(['courier', 'onsite'].includes(mode), '请选择有效的交样方式');
    assert(!v || mode === (v.deliveryMode || 'courier'), '已建批次不能更换交样方式');
    if (mode === 'onsite') assert(!text(merged.carrier) && !text(merged.trackingNo), '现场交样无需填写物流');
    if (v && !['pending', 'onsite'].includes(v.status)) {
      assert(Number(merged.quantity) === v.quantity && (!fields.typeId || fields.typeId === v.typeId) && merged.carrier === v.carrier && merged.trackingNo === v.trackingNo, '寄出后不能更改数量、类型或包裹');
    }
    if (v?.onsiteWorkflow && Number(merged.quantity) !== v.quantity) {
      onsiteAssert(!v.deleted && !v.onsiteWorkflow.receipt, 'CONFLICT', '登记收样后不能更改申报数量。');
      v.onsiteWorkflow.revision += 1;
    }
    const p = mode === 'onsite' ? null : parcel(s, merged.carrier, merged.trackingNo);
    if (!v) {
      let t = fields.typeId ? s.types.find((a) => a.id === fields.typeId) : null; assert(!fields.typeId || t, '样品类型不存在');
      if (t) {
        // 选用已有档案：只登记本次寄样，档案的归档状态与共享依据沿用同一判定
        assert(!t.archived, '该规格档案已归档，不能用于新寄样');
        assert(typeSelectable(s, t), '样品类型不存在');
      } else {
        // 新建档案必须有可辨认规格，否则同名档案无法人工区分
        assert(text(merged.spec), '请填写可辨认规格');
        const number = issueNumber(s, 'type');
        // 新建档案默认在仓库内共享：买手已显式选择「新建规格档案」且界面说明可见范围，
        // 否则同事无法在候选里核对同名档案；可见范围仍由管理员 updateType 收窄
        t = { ...number, name: text(merged.name), spec: text(merged.spec), category: clone(merged.category), categoryId: category.id, ownerId: current(s).id, visibility: NEW_TYPE_VISIBILITY, archived: false, nextUnit: 0 };
        s.types.push(t);
      }
      v = { ...issueNumber(s, 'sample'), typeId: t.id, submitterId: current(s).id, ownerId: current(s).id, status: mode === 'onsite' ? 'onsite' : 'pending', settled: false, createdAt: now(), shippedAt: '', receipt: null, deleted: false }; s.samples.unshift(v);
    } else if (fields.typeId) assert(fields.typeId === v.typeId, '现有寄样记录不能更换类型');
    const previous = id ? { ...v } : null;
    changeSheet(v, fields.sheetChange, mayViewSensitive(s, current(s)));
    Object.assign(v, data, { quantity: Number(merged.quantity), deliveryMode: mode, parcelId: p?.id || '', carrier: p?.carrier || '', trackingNo: p?.trackingNo || '', updatedAt: now() });
    const changes = previous ? sampleChanges(previous, v) : v.sheet ? sheetChanges(null, v.sheet) : null;
    log(s, v, id ? '修改样品' : '新增样品', id ? '保存样品资料' : (mode === 'onsite' ? '登记现场批次' : '建立寄样档案'), null, changes ? { changes } : {});
    return view(s, v);
  }),
  addSampleNote: async (id, note) => transaction(state => {
    const sample = row(state, id);
    editable(state, sample);
    assert(!sample.deleted, '已归档样品不可追加进展');
    assert(typeof note === 'string' && note.trim() && note.trim().length <= 500, '请输入 1–500 字的进展说明');
    log(state, sample, '样品进展', note.trim());
  }),
  deleteSample: async (id) => transaction((s) => { const v = row(s, id); editable(s, v); assert(!v.deleted, '已归档'); v.deleted = true; v.deletedAt = now(); v.deletedBy = current(s).id; log(s, v, '软删除样品', '归档；库存、异常和历史保留'); }),
  // 规格档案的归档与可见范围：归档关闭新寄样选用，既有寄样、编号与库存归属不受影响
  setPresentationMode: async (enabled) => transaction(state => {
    admin(state);
    assert(typeof enabled === 'boolean', '演示模式设置无效');
    if ((state.presentationMode === true) === enabled) return;
    state.presentationMode = enabled;
    log(state, null, '修改演示模式', enabled ? '开启演示模式' : '关闭演示模式');
  }),
  setSensitiveLock: async (locked, previous) => transaction(state => {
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
  }),
  setNumberPrefix: async (kind, previous, value) => transaction(state => {
    admin(state);
    assert(['type', 'sample'].includes(kind), '请选择编号类型');
    assert(typeof value === 'string' && /^[A-Z][A-Z0-9]{0,11}$/.test(value), '请输入 1–12 位大写字母或数字，以字母开头');
    const prefixes = numberPrefixes(state);
    assert(previous === prefixes[kind] || value === prefixes[kind], '编号前缀已变更，请刷新后重试');
    if (value !== prefixes[kind]) {
      const field = kind === 'sample' ? '寄样编号前缀' : '规格合集编号前缀';
      state.numberPrefixes = { ...prefixes, [kind]: value };
      log(state, null, '修改编号规则', field + ' ' + previous + ' → ' + value);
      Object.assign(state.logs[0], {objectKind: 'settings', objectId: 'number-' + kind, objectName: field,
        changes: [{ field, before: previous, after: value }]});
    }
  }),
  updateType: async (id, fields) => transaction((s) => {
    admin(s);
    const t = s.types.find((a) => a.id === id); assert(t, '规格档案不存在');
    if (fields.archived !== undefined) assert(typeof fields.archived === 'boolean', '归档状态无效');
    if (fields.visibility !== undefined) assert(fields.visibility === 'public' || fields.visibility === 'private', '可见范围无效');
    assert(fields.archived !== undefined || fields.visibility !== undefined, '请选择要修改的档案设置');
    if (fields.archived !== undefined) t.archived = fields.archived;
    if (fields.visibility !== undefined) t.visibility = fields.visibility;
    t.updatedAt = now(); t.updatedBy = current(s).id;
    log(s, null, '修改规格档案', `${t.code} ${t.name}；归档 ${t.archived ? '是' : '否'}；范围 ${t.visibility === 'private' ? '私有' : '公开'}`);
    return { ...t, spec: t.spec || '', archived: Boolean(t.archived), visibility: t.visibility === 'private' ? 'private' : 'public' };
  }),
  shipSample: async (id) => transaction((s) => { const v = row(s, id); assert(v.status === 'pending', '样品已寄出'); assert(canShip(s, v), '无样品操作权限'); v.status = 'transit'; v.shippedAt = now(); log(s, v, '确认寄出', '包裹已寄出'); return view(s, v); }),
  receiveSamples: async (entries, commandId) => transaction((s) => {
    admin(s); assert(text(commandId), '收货请求缺少操作编号');
    const cid = `${current(s).id}:${text(commandId)}`;
    assert(Array.isArray(entries) && entries.length, '请选择样品，不可重复');
    // 先按规范化 sampleId 查重，指纹才有确定定义：重复行的相对次序不可判定
    const ids = entries.map((e) => text(e.id));
    assert(ids.every(Boolean) && new Set(ids).size === ids.length, '请选择样品，不可重复');
    const rows = entries.map((e, i) => [ids[i], Number(e.quantity), text(e.shelfId), text(e.note)])
      .sort(byKey);
    const fingerprint = JSON.stringify({ v: 2, rows });
    const record = s.commands[cid];
    if (record) {
      // 旧记录只有指纹没有版本号，必须按当时的 JSON.stringify(entries) 原样比对，不能与新指纹混比
      const expected = record.v === 2 ? fingerprint : JSON.stringify(entries);
      if (record.fingerprint !== expected) conflict('操作编号已用于其他收货内容');
      return record.result;
    }
    // 编号格式只约束新操作，排在重放之后，历史短编号仍可重放
    assert(/^[A-Za-z0-9-]{16,96}$/.test(text(commandId)), '收货请求编号无效');
    // 有收货痕迹却没有原结果时服务端无法按编号定性，再写一次就是重复入账：fail-closed，交给页面核实
    if (s.receipts.some((r) => r.commandBy === current(s).id && r.commandId === text(commandId))) {
      conflict('该操作编号已有收货记录但缺少原结果，请联系管理员核实');
    }
    entries.forEach((e, i) => { const v = row(s, ids[i]); assert(v.status === 'transit' && !v.settled, '该寄样已结算或尚未寄出'); assert(int(e.quantity) && Number(e.quantity) <= remaining(s, v), '本次实收不能超过待收数量，超收请补建记录'); assert(s.shelves.some((sh) => sh.id === text(e.shelfId) && !sh.deleted), '请选择有效货架'); if (Number(e.quantity) < remaining(s, v)) assert(text(e.note), '请填写少件说明'); });
    const result = entries.map((e, i) => {
      const v = row(s, ids[i]); const receipt = { id: key(s, 'receipt'), sampleId: v.id, quantity: Number(e.quantity), shelfId: text(e.shelfId), shelfName: s.shelves.find(shelf => shelf.id === text(e.shelfId)).name, receiver: current(s).name, receivedAt: now(), note: text(e.note), commandId: text(commandId), commandBy: current(s).id };
      s.receipts.push(receipt); mint(s, v, receipt); v.receipt = receipt;
      if (received(s, v) === v.quantity) { v.settled = true; v.status = 'stored'; }
      else if (!s.exceptions.some((ex) => ex.sampleId === v.id && ex.kind === 'quantity' && ex.status === 'open')) newException(s, v, { kind: 'quantity', note: receipt.note, assigneeId: s.users.some(u => u.id === v.ownerId && u.active) && !v.handoverPending ? v.ownerId : current(s).id });
      log(s, v, '签收入库', `本次实收 ${e.quantity} 件，货架 ${s.shelves.find((sh) => sh.id === text(e.shelfId)).name}`); return view(s, v);
    });
    s.commands[cid] = { v: 2, fingerprint, result }; return result;
  }),
  // 只读核实：不包 transaction()，查询本身不写库、不涨 revision
  receiptResult: async (commandId) => {
    const s = db(); admin(s);
    assert(text(commandId), '缺少操作编号');
    const record = s.commands[`${current(s).id}:${text(commandId)}`];
    if (record) return clone({ status: 'found', result: record.result });
    const mine = s.receipts.some((r) => r.commandBy === current(s).id && r.commandId === text(commandId));
    return { status: mine ? 'inconsistent' : 'absent' };
  },
  disposeUnits: async (sampleId, unitIds, action, reason, destination) => transaction((s) => {
    admin(s); const v = row(s, sampleId);
    assert(['consumed', 'returned', 'scrapped'].includes(action) && text(reason), '请选择处置动作并填写原因');
    assert(action !== 'returned' || text(destination), '退样请填写去向/运单');
    assert(Array.isArray(unitIds) && unitIds.length && new Set(unitIds).size === unitIds.length, '请选择不重复的单件');
    const units = unitIds.map((id) => s.units.find((a) => a.id === id)); assert(units.every((a) => a && a.sampleId === sampleId && a.status === 'stored'), '单件不存在、已处置或不属于该寄样');
    units.forEach((a) => Object.assign(a, { status: action, reason: text(reason), destination: text(destination), disposedAt: now(), actor: current(s).name }));
    log(s, v, { consumed: '消耗', returned: '退样', scrapped: '报废' }[action], `${units.map((a) => a.code).join('、')}；${text(reason)}${destination ? `；去向 ${text(destination)}` : ''}`); return view(s, v);
  }),
  openException: async (sampleId, fields) => transaction((s) => { const v = row(s, sampleId); editable(s, v); assert(fields.kind !== 'unclaimed', '无档案包裹请使用待认领入口'); return exceptionView(s, newException(s, v, fields)); }),
  addExceptionNote: async (id, note) => transaction((s) => { const e = s.exceptions.find((a) => a.id === id); assert(e && e.status === 'open' && (current(s).role === 'admin' || (current(s).id === e.assigneeId && !e.handoverPending && (e.sampleId ? canReadSample(s.samples.find(v => v.id === e.sampleId), current(s)) : current(s).role === 'internalBuyer'))), '无异常跟进权限'); assert(text(note), '请填写跟进说明'); e.notes.push({ note: text(note), actorId: current(s).id, actor: current(s).name, time: now() }); log(s, e.sampleId ? row(s, e.sampleId) : null, '异常跟进', text(note), e.parcelId); return exceptionView(s, e); }),
  resolveException: async (id, fields) => transaction((s) => {
    admin(s); const e = s.exceptions.find((a) => a.id === id); assert(e && e.status === 'open' && text(fields.resolution), '请选择未解决异常并填写处理结果'); assert(e.kind !== 'unclaimed' || e.sampleId, '请先关联认领记录');
    const v = e.sampleId ? row(s, e.sampleId) : null;
    if (fields.shortClose) {
      assert(e.kind === 'quantity' && v && v.status === 'transit' && !v.settled, '仅运输中的数量异常可短收结清');
      const actual = received(s, v);
      assert(actual < v.quantity, '已收齐，请刷新记录');
      v.settled = true;
      v.status = 'stored';
      v.shortClosedAt = now();
      v.shortCloseReason = text(fields.resolution);
      v.shortCloseSnapshot = { declared: v.quantity, received: actual, shortage: v.quantity - actual,
        evidence: v.shortCloseReason, closedAt: v.shortClosedAt, operationKey: 'short-close:' + e.id };
    }
    if (e.kind === 'quantity') assert(v.settled, '请先补收齐或明确短收结清');
    Object.assign(e, { status: 'resolved', resolution: text(fields.resolution), resolvedAt: now(), resolvedBy: current(s).id }); log(s, v, '解决异常', e.resolution, e.parcelId); return exceptionView(s, e);
  }),
  receiveLateArrival: async (sampleId, fields) => transaction((s) => {
    admin(s);
    const sample = row(s, sampleId);
    assert(sample.shortCloseSnapshot, '此寄样没有可核对的短少结案快照');
    const evidenceRef = text(fields.evidenceRef);
    const quantity = Number(fields.quantity);
    const carrier = text(fields.carrier);
    const trackingNo = text(fields.trackingNo).replace(/\s/g, '').toUpperCase();
    assert(evidenceRef && evidenceRef.length <= 120 && int(quantity) && quantity <= 100, '请填写可核实的批次凭据和 1–100 件实收量');
    assert(Boolean(carrier) === Boolean(trackingNo) && carrier.length <= 60 && trackingNo.length <= 100,
      '新运单需要快递公司和运单号');
    s.arrivals ||= [];
    const parcelId = carrier ? parcel(s, carrier, trackingNo).id : sample.parcelId;
    const previous = s.arrivals.find(item => item.sampleId === sampleId && item.evidenceRef === evidenceRef);
    if (previous) {
      assert(previous.quantity === quantity && previous.parcelId === parcelId, '该批次凭据已用于其他内容');
      return { id: previous.id };
    }
    const unfilled = arrivalSummary(s, sample, 0).unfilledQty;
    const batch = { id: key(s, 'arrival'), sampleId, parcelId, evidenceRef, quantity, receiverId: current(s).id,
      receivedAt: now(), operationKey: 'arrival:' + sampleId + ':' + evidenceRef };
    s.arrivals.push(batch);
    for (let index = 0; index < quantity; index += 1) {
      const replacement = index < unfilled;
      mintUnit(s, sample, { arrivalId: batch.id, arrivalKind: replacement ? 'replacement' : 'excess',
        status: replacement ? 'pendingShelf' : 'quarantined', receivedAt: batch.receivedAt });
    }
    log(s, sample, '后补到货', batch.id + ' · 实收 ' + quantity + ' 件', parcelId);
    return { id: batch.id };
  }),
  shelveLateUnit: async (sampleId, unitId, shelfId) => transaction((s) => {
    admin(s);
    const sample = row(s, sampleId);
    const unit = s.units.find(item => item.id === unitId && item.sampleId === sampleId);
    assert(unit?.arrivalKind === 'replacement' && s.shelves.some(shelf => shelf.id === shelfId && !shelf.deleted), '请选择可上架的抵补单件和有效库位');
    if (unit.status === 'stored' && unit.shelfId === shelfId) return { id: unit.id };
    assert(unit.status === 'pendingShelf', '单件已流转，请刷新');
    Object.assign(unit, { shelfId, status: 'stored', shelvedAt: now() });
    log(s, sample, '后补上架', unit.code + ' · ' + shelfId);
    return { id: unit.id };
  }),
  correctLateUnit: async (sampleId, unitId, expectedStatus, rawReason) => transaction((s) => {
    admin(s);
    const sample = row(s, sampleId);
    const unit = s.units.find(item => item.id === unitId && item.sampleId === sampleId);
    const reason = text(rawReason);
    assert(unit?.arrivalId && reason && reason.length <= 200, '请选择后补单件并填写更正原因');
    if (unit.status === 'voided' && unit.correction?.reason === reason && unit.correction.previous === expectedStatus) return { id: unit.id };
    assert(['pendingShelf', 'quarantined', 'stored'].includes(expectedStatus) && unit.status === expectedStatus,
      '单件状态已变化或实物已离库，请先核实流转记录');
    unit.correction = { reason, previous: unit.status, at: now(), actorId: current(s).id,
      operationKey: 'arrival-correction:' + unit.id };
    unit.status = 'voided';
    log(s, sample, '冲销误录后补件', unit.code + ' · ' + reason);
    return { id: unit.id };
  }),
  openUnclaimedParcel: async (fields) => transaction((s) => { admin(s); const p = parcel(s, fields.carrier, fields.trackingNo); assert(!s.exceptions.some((e) => e.parcelId === p.id && e.kind === 'unclaimed' && e.status === 'open'), '该包裹已有待认领异常'); const e = newException(s, null, { ...fields, kind: 'unclaimed' }, p.id); return { parcel: p, exception: exceptionView(s, e) }; }),
  linkParcelException: async (id, sampleId) => transaction((s) => { admin(s); const e = s.exceptions.find((a) => a.id === id); const v = row(s, sampleId); assert(e && e.kind === 'unclaimed' && e.status === 'open' && !e.sampleId && v.parcelId === e.parcelId, '请选择该待认领包裹对应的寄样记录'); e.sampleId = v.id; log(s, v, '认领包裹', '关联寄样档案，仍需核收'); return exceptionView(s, e); }),
  addUser: async (fields) => transaction((s) => { admin(s); assert(text(fields.name) && ['buyer', 'internalBuyer', 'admin'].includes(fields.role), '请填写姓名和有效角色'); const u = { id: key(s, 'user'), name: text(fields.name), role: fields.role, department: text(fields.department), active: true }; s.users.push(u); log(s, null, '新增人员', `${u.name} ${u.role}`); return u; }),
  handoverUser: async (sourceId, targetId) => transaction((s) => { admin(s); const source = s.users.find((u) => u.id === sourceId && u.active); const target = s.users.find((u) => u.id === targetId && u.active); assert(source && target && sourceId !== targetId && sourceId !== current(s).id, '请选择有效人员，不能停用当前身份'); assert(source.role !== 'admin' || s.users.filter((u) => u.active && u.role === 'admin').length > 1, '不能停用最后管理员'); assert(s.samples.filter(v => v.ownerId === sourceId).every(v => canTakeDuty(target, v)) &&
      s.exceptions.filter(e => e.status === 'open' && e.assigneeId === sourceId).every(e =>
        canTakeDuty(target, s.samples.find(v => v.id === e.sampleId))), '接手人无权查看待交接事项');
    s.samples.filter((v) => v.ownerId === sourceId).forEach((v) => { v.ownerId = targetId; }); s.exceptions.filter((e) => e.status === 'open' && e.assigneeId === sourceId).forEach((e) => { e.assigneeId = targetId; }); source.active = false; delete source.sampleExport; log(s, null, '人员停用并交接', `${source.name} → ${target.name}`); return snapshot(s); }),
  resolveCode: async (code) => resolveWarehouseCode(db(), code),
  recordCameraScan: async (kind, objectId, memberId, requestId) => transaction((s) => {
    const u = current(s);
    assert(u.id === memberId, '当前成员已变化，请重新扫码');
    assert(typeof requestId === 'string' && /^scan-[a-z0-9-]{8,70}$/.test(requestId), '扫码操作编号无效');
    const idKey = { sample: 'sampleId', unit: 'unitId', type: 'typeId', shelf: 'shelfId' }[kind];
    const resolved = typeof objectId === 'string' && idKey && resolveWarehouseCode(s, objectId);
    assert(resolved && resolved.kind === kind && resolved[idKey] === objectId, '此扫码对象不可查看');
    const previous = s.logs.find((event) => event.actorId === u.id && event.scanRequestId === requestId);
    if (previous) {
      assert(previous.objectKind === kind && previous.objectId === objectId, '扫码操作编号已用于其他对象');
      return;
    }
    const sample = resolved.sampleId ? row(s, resolved.sampleId) : null;
    const objectName = kind === 'shelf' ? s.shelves.find((shelf) => shelf.id === objectId).name
      : kind === 'type' ? resolved.type.name : sample.name;
    log(s, sample, '扫码查询', '相机识别', null, { objectKind: kind, objectId, objectName, scanRequestId: requestId });
  }),
  logScan: async (id) => transaction((s) => { const v = row(s, id); log(s, v, '扫码查询', '打开档案'); }),
  };
  return api;
}

module.exports = { bindReadPrincipal, canTakeDuty, canReadSample, mayViewSensitive, sheetName, categoryCatalog, selectedCategory, text, assert, int, CATEGORIES, createWarehouseApi, validateState, snapshot, parcel, mint, key, current, log, stripSensitiveResult, typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable, onsiteOperationId, onsitePhase };
