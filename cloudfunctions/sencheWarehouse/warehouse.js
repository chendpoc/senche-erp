const int = (v) => Number.isSafeInteger(Number(v)) && Number(v) > 0 && Number(v) <= 10000;
const text = (v) => String(v || '').trim();
const assert = (v, message) => { if (!v) throw new Error(message); };
// 编号冲突是唯一需要页面区分处理的业务错误：handler 只透传带此码的错误
const conflict = (message) => { const error = new Error(message); error.code = 'RECEIPT_CONFLICT'; throw error; };
const STATUSES = { pending: '待寄出', transit: '运输中', stored: '核收结算' };
const CATEGORIES = [
  { name: '家居生活', children: ['杯壶器皿', '家纺收纳', '清洁日用'] },
  { name: '食品饮料', children: ['休闲零食', '茶饮冲调'] },
  { name: '个护美妆', children: ['身体护理', '护肤彩妆'] },
];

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
function key(s, prefix) { s.sequence += 1; return `${prefix}-${s.sequence}`; }
function parcel(s, carrier, trackingNo) {
  carrier = text(carrier); trackingNo = text(trackingNo).replace(/\s/g, '').toUpperCase();
  assert(carrier && trackingNo, '请填写快递公司和运单号');
  let p = s.parcels.find((v) => v.carrier === carrier && v.trackingNo === trackingNo);
  if (!p) { p = { id: key(s, 'parcel'), carrier, trackingNo }; s.parcels.push(p); }
  return p;
}
function mint(s, sample, receipt) {
  const t = s.types.find((v) => v.id === sample.typeId);
  for (let i = 0; i < Number(receipt.quantity); i += 1) {
    t.nextUnit += 1;
    const code = `${t.code}-${String(t.nextUnit).padStart(5, '0')}`;
    s.units.push({ id: key(s, 'unit'), code, typeId: t.id, sampleId: sample.id, shelfId: receipt.shelfId, status: 'stored', receivedAt: receipt.receivedAt });
  }
}
function validateState(s) {
  const unique = (rows) => rows.every((v) => v && text(v.id)) && new Set(rows.map((v) => v.id)).size === rows.length;
  assert(['users', 'samples', 'types', 'parcels', 'receipts', 'units', 'exceptions', 'logs', 'shelves'].every((k) => unique(s[k])), '本地数据主键无效或重复');
  assert(Number.isSafeInteger(s.sequence) && Number.isSafeInteger(s.logSequence) && s.commands && typeof s.commands === 'object', '本地序号无效');
  assert(s.users.every((u) => ['buyer', 'admin'].includes(u.role) && typeof u.active === 'boolean') && s.users.some((u) => u.active && u.role === 'admin') && s.users.some((u) => u.id === s.userId), '本地人员数据无效');
  const has = (rows, id) => rows.some((v) => v.id === id);
  assert(s.types.every((t) => text(t.code) && Number.isSafeInteger(t.nextUnit) && t.nextUnit >= 0) && new Set(s.types.map((t) => t.code)).size === s.types.length, '本地类型编号无效');
  // 规格档案的归档／可见范围／规格是可选字段：历史档案缺字段仍按公开、未归档、规格未登记处理
  assert(s.types.every((t) => (t.spec === undefined || typeof t.spec === 'string') &&
    (t.archived === undefined || typeof t.archived === 'boolean') &&
    (t.visibility === undefined || t.visibility === 'public' || t.visibility === 'private') &&
    (t.ownerId === undefined || t.ownerId === null || text(t.ownerId)) &&
    (t.category === undefined || (Array.isArray(t.category) && t.category.length <= 2))), '本地规格档案字段无效');
  assert(s.samples.every((v) => text(v.code) && int(v.quantity) && ['pending', 'transit', 'stored'].includes(v.status) && typeof v.settled === 'boolean' && has(s.types, v.typeId) && has(s.parcels, v.parcelId) && has(s.users, v.ownerId) && has(s.users, v.submitterId) && Array.isArray(v.category)), '本地样品引用无效');
  assert(new Set(s.samples.map((v) => v.code)).size === s.samples.length, '本地寄样编号重复');
  assert(s.receipts.every((r) => int(r.quantity) && has(s.samples, r.sampleId) && has(s.shelves, r.shelfId)), '本地收货引用无效');
  assert(s.units.every((v) => text(v.code) && ['stored', 'consumed', 'returned', 'scrapped'].includes(v.status) && has(s.samples, v.sampleId) && has(s.types, v.typeId) && has(s.shelves, v.shelfId) && s.samples.find((r) => r.id === v.sampleId).typeId === v.typeId) && new Set(s.units.map((v) => v.code)).size === s.units.length, '本地单件引用无效');
  assert(s.exceptions.every((e) => ['open', 'resolved'].includes(e.status) && has(s.users, e.assigneeId) && has(s.parcels, e.parcelId) && (!e.sampleId || has(s.samples, e.sampleId))), '本地异常引用无效');
  assert(s.parcels.every((p) => text(p.carrier) && text(p.trackingNo)), '本地包裹数据无效');
  return s;
}
function current(s) { const u = s.users.find((v) => v.id === s.userId); assert(u && u.active, '当前身份已停用'); return u; }
function admin(s) { assert(current(s).role === 'admin', '仅管理员可操作'); }
function row(s, id) { const v = s.samples.find((r) => r.id === id); assert(v, '样品不存在'); assert(!v.deleted || current(s).role === 'admin', '样品已归档'); return v; }
function editable(s, v) { assert(current(s).role === 'admin' || v.ownerId === current(s).id, '无样品操作权限'); }
function log(s, sample, action, detail, parcelId) {
  const u = current(s); s.logSequence += 1;
  s.logs.unshift({ id: `log-${s.logSequence}`, sampleId: sample ? sample.id : '', parcelId: parcelId || (sample && sample.parcelId) || '', sampleName: sample ? sample.name : '待认领包裹', actorId: u.id, actor: u.name, action, detail, time: now() });
}
function received(s, v) { return s.receipts.filter((r) => r.sampleId === v.id).reduce((n, r) => n + Number(r.quantity), 0); }
function remaining(s, v) { return v.settled ? 0 : Math.max(0, v.quantity - received(s, v)); }
function own(s, v) { return current(s).role === 'admin' || v.ownerId === current(s).id; }
// 共享依据只认档案上明确写出的可见范围：历史档案缺 visibility 时不得默认公开
function typeShared(s, t, user) {
  if (!t) return false;
  const viewer = user || current(s);
  if (viewer.role === 'admin') return true;
  if (t.ownerId === viewer.id) return true;
  return t.visibility === 'public';
}
// 查阅资格在共享依据之外，还包括本人既有寄样所属的档案：历史归属与扫码照常，但不因此获得新选资格
function typeVisible(s, t, user) {
  if (typeShared(s, t, user)) return true;
  if (!t) return false;
  const viewer = user || current(s);
  return s.samples.some((v) => v.typeId === t.id && !v.deleted && v.ownerId === viewer.id);
}
// 归档只关掉「新寄样选用」：原寄样、扫码与库存归属继续按原档案办理
function typeSelectable(s, t, user) { return typeShared(s, t, user) && !t.archived; }
// 档案分类优先取档案自存的分类；历史档案只由有权查阅的在办寄样推导，归档寄样不贡献档案资料
function typeCategory(s, t, user) {
  if (Array.isArray(t.category) && t.category.length) return t.category.join(' / ');
  const viewer = user || current(s);
  const shared = typeShared(s, t, viewer);
  const counts = new Map();
  for (const sample of s.samples) {
    if (sample.typeId !== t.id || sample.deleted) continue;
    // 无权查阅他人寄样的成员不能借分类推导看到其资料
    if (viewer.role !== 'admin' && !shared && sample.ownerId !== viewer.id) continue;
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
  return { ...clone(e), assigneeName: u ? u.name : '', notes: clone(e.notes || []) };
}
// 档案标识与带档案编号前缀的单件编号按同一查阅资格脱敏：读出口（寄样视图、货架扫码）共用这一处规则
function typeFieldsHidden(s, typeId, viewer) {
  return !typeVisible(s, s.types.find((row) => row.id === typeId), viewer);
}
function view(s, v) {
  const u = current(s); const sensitive = u.role === 'admin'; const logistics = own(s, v);
  const copy = clone(v); const t = s.types.find((a) => a.id === v.typeId);
  // 档案标识也是可见字段：无权查阅该档案时，寄样视图不代为透露档案关联 ID 与编号
  const typeReadable = typeVisible(s, t, u);
  copy.typeCode = typeReadable ? t.code : '';
  copy.typeId = typeReadable ? v.typeId : '';
  copy.typeReadable = typeReadable;
  copy.ownerName = s.users.find((a) => a.id === v.ownerId).name;
  copy.submitterName = s.users.find((a) => a.id === v.submitterId).name;
  copy.statusLabel = STATUSES[v.status]; copy.statusTheme = { pending: 'warning', transit: 'primary', stored: 'success' }[v.status];
  copy.canEdit = own(s, v); copy.canReceive = sensitive && v.status === 'transit' && !v.settled;
  copy.sensitiveVisible = sensitive; copy.logisticsVisible = logistics;
  copy.receivedQuantity = received(s, v); copy.remainingQuantity = remaining(s, v); copy.receivableQuantity = copy.remainingQuantity; copy.historicalGap = v.quantity - copy.receivedQuantity;
  copy.units = s.units.filter((a) => a.sampleId === v.id).map((a) => ({ ...a, ...(typeReadable ? {} : { typeId: '', code: '' }), shelfName: (s.shelves.find((b) => b.id === a.shelfId) || {}).name || '', statusLabel: { stored: '在库', consumed: '已消耗', returned: '已退样', scrapped: '已报废' }[a.status] }));
  copy.stockQuantity = copy.units.filter((a) => a.status === 'stored').length;
  copy.receipts = clone(s.receipts.filter((a) => a.sampleId === v.id));
  copy.exceptions = s.exceptions.filter((a) => a.sampleId === v.id && (logistics || a.assigneeId === u.id)).map((a) => { const e = exceptionView(s, a); if (!logistics) delete e.parcelId; return e; });
  copy.shelfName = v.receipt ? (s.shelves.find((a) => a.id === v.receipt.shelfId) || {}).name || '待分配' : '待分配';
  copy.icon = { 家居生活: 'shop', 食品饮料: 'gift', 个护美妆: 'heart' }[v.category[0]] || 'image'; copy.color = { 家居生活: 'blue', 食品饮料: 'orange', 个护美妆: 'green' }[v.category[0]] || 'blue';
  if (!sensitive) { delete copy.cost; delete copy.contact; }
  if (logistics) copy.parcel = clone(s.parcels.find((a) => a.id === v.parcelId));
  else { delete copy.carrier; delete copy.trackingNo; delete copy.parcelId; copy.receipts = []; if (copy.receipt) copy.receipt = { ...copy.receipt, note: '' }; }
  // view() 是唯一读出口，两个分支之后统一剔除，首次返回与 commands 重放返回因此逐字节一致
  copy.receipts = copy.receipts.map(stripOperation);
  if (copy.receipt) copy.receipt = stripOperation(copy.receipt);
  copy.nextAction = v.status === 'pending' ? `待 ${copy.ownerName} 寄出` : (v.settled ? '核收已结算' : '待管理员核收');
  return copy;
}
function tasks(s) {
  const all = []; const admins = s.users.filter((v) => v.active && v.role === 'admin'); const receiving = admins[0];
  s.samples.forEach((v) => {
    if (v.status === 'pending' || !v.settled) {
      const assigned = v.status === 'pending' && !v.deleted ? s.users.find((a) => a.id === v.ownerId) : receiving;
      all.push({ id: `task-${v.id}`, kind: v.status === 'pending' ? 'ship' : 'receive', sampleId: v.id, parcelId: v.parcelId, title: v.name, reason: (v.deleted ? '归档后由管理员接管 · ' : '') + (v.status === 'pending' ? '待寄出' : `待核收 ${remaining(s, v)} 件`), assigneeId: assigned.id, assigneeName: assigned.name });
    }
  });
  s.exceptions.filter((e) => e.status === 'open').forEach((e) => { const archived = e.sampleId && s.samples.some((v) => v.id === e.sampleId && v.deleted); const assigned = archived ? receiving : s.users.find((a) => a.id === e.assigneeId); all.push({ id: `task-${e.id}`, kind: e.sampleId ? 'exception' : 'unclaimed', sampleId: e.sampleId || '', parcelId: e.parcelId, exceptionId: e.id, title: e.kind === 'unclaimed' ? '待认领包裹' : '样品异常', reason: (archived ? '归档后由管理员接管 · ' : '') + e.note, assigneeId: assigned.id, assigneeName: assigned.name }); });
  return all.filter((v) => current(s).role === 'admin' || v.assigneeId === current(s).id).map((v) => { if (current(s).role !== 'admin' && v.sampleId && !s.samples.some((r) => r.id === v.sampleId && r.ownerId === current(s).id)) { const copy = { ...v }; delete copy.parcelId; return copy; } return v; });
}
function snapshot(s) {
  const u = current(s); const samples = s.samples.filter((v) => !v.deleted).map((v) => view(s, v));
  const permittedParcels = s.parcels.filter((p) => u.role === 'admin' || s.samples.some((v) => v.parcelId === p.id && v.ownerId === u.id && !v.deleted) || s.exceptions.some((e) => e.kind === 'unclaimed' && e.parcelId === p.id && e.assigneeId === u.id && (!e.sampleId || s.samples.some((r) => r.id === e.sampleId && !r.deleted))));
  return clone({ user: u, users: s.users, categories: CATEGORIES, samples, archivedSamples: u.role === 'admin' ? s.samples.filter((v) => v.deleted).map((v) => view(s, v)) : [], types: s.types.filter((t) => typeVisible(s, t, u)).map((t) => ({ ...t, spec: t.spec || '', archived: Boolean(t.archived), visibility: t.visibility === 'public' ? 'public' : 'private', shared: typeShared(s, t, u), category: typeCategory(s, t, u), selectable: typeSelectable(s, t, u), stockQuantity: s.units.filter((v) => v.typeId === t.id && v.status === 'stored').length })), parcels: permittedParcels.map((p) => ({ ...p, sampleIds: s.samples.filter((v) => v.parcelId === p.id && (u.role === 'admin' || (!v.deleted && v.ownerId === u.id))).map((v) => v.id) })), tasks: tasks(s), unclaimedExceptions: s.exceptions.filter((e) => e.kind === 'unclaimed' && (u.role === 'admin' || (e.assigneeId === u.id && (!e.sampleId || s.samples.some((r) => r.id === e.sampleId && !r.deleted))))).map((e) => exceptionView(s, e)), shelves: s.shelves.map((v) => ({ ...v, count: samples.filter((a) => a.receipt && a.receipt.shelfId === v.id).length, stockQuantity: s.units.filter((a) => a.shelfId === v.id && a.status === 'stored').length })), counts: { total: samples.length, pending: samples.filter((v) => v.status === 'pending').length, transit: samples.filter((v) => v.status === 'transit').length, stored: samples.filter((v) => v.status === 'stored').length, mine: samples.filter((v) => v.ownerId === u.id).length, stock: s.units.filter((v) => v.status === 'stored').length }, logs: s.logs.filter((l) => u.role === 'admin' || s.samples.some((v) => v.id === l.sampleId && !v.deleted && v.ownerId === u.id)) });
}
function newException(s, sample, fields, parcelId) {
  assert(['quantity', 'damaged', 'wrong', 'other', 'unclaimed'].includes(fields.kind), '异常类型无效');
  assert(text(fields.note), '请填写异常说明');
  const assigneeId = fields.assigneeId || (sample && sample.ownerId) || current(s).id;
  assert(s.users.some((u) => u.id === assigneeId && u.active), '请选择有效负责人');
  const e = { id: key(s, 'exception'), sampleId: sample ? sample.id : '', parcelId: parcelId || sample.parcelId, kind: fields.kind, note: text(fields.note), assigneeId, status: 'open', createdAt: now(), notes: [] };
  s.exceptions.push(e); log(s, sample, '登记异常', e.note, e.parcelId); return e;
}
function createWarehouseApi(db, persist) {
function transaction(fn) {
  const candidate = clone(db()); current(candidate);
  const result = fn(candidate);
  validateState(candidate); persist(candidate);
  return clone(result === undefined ? { success: true } : result);
}
const api = {
  getSnapshot: async () => snapshot(db()),
  getSample: async (id) => {
    const s = db(); current(s); const raw = s.samples.find((v) => v.id === id);
    if (!raw || (raw.deleted && current(s).role !== 'admin')) return null;
    const sample = view(s, raw);
    return clone({ sample, units: sample.units, exceptions: sample.exceptions, receipts: sample.receipts, logs: own(s, raw) ? s.logs.filter((l) => l.sampleId === id) : [], shelves: s.shelves, user: current(s) });
  },
  saveSample: async (fields, id) => transaction((s) => {
    let v = id ? row(s, id) : null; if (v) editable(s, v);
    const data = {};
    ['name', 'brand', 'category', 'spec', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'].forEach((k) => { if (fields[k] !== undefined) data[k] = clone(fields[k]); });
    if (current(s).role === 'admin') ['cost', 'contact'].forEach((k) => { if (fields[k] !== undefined) data[k] = fields[k]; });
    const merged = { ...(v || {}), ...data };
    assert(text(merged.name) && text(merged.supplier), '请填写样品名称和厂家');
    assert(int(merged.quantity), '数量应为1至10000的整数');
    assert(Array.isArray(merged.category) && CATEGORIES.some((c) => c.name === merged.category[0] && c.children.includes(merged.category[1])), '请选择有效分类');
    if (v && v.status !== 'pending') {
      assert(Number(merged.quantity) === v.quantity && (!fields.typeId || fields.typeId === v.typeId) && merged.carrier === v.carrier && merged.trackingNo === v.trackingNo, '寄出后不能更改数量、类型或包裹');
    }
    const p = parcel(s, merged.carrier, merged.trackingNo);
    if (!v) {
      let t = fields.typeId ? s.types.find((a) => a.id === fields.typeId) : null; assert(!fields.typeId || t, '样品类型不存在');
      if (t) {
        // 选用已有档案：只登记本次寄样，档案的归档状态与共享依据沿用同一判定
        assert(!t.archived, '该规格档案已归档，不能用于新寄样');
        assert(typeSelectable(s, t), '样品类型不存在');
      } else {
        // 新建档案必须有可辨认规格，否则同名档案无法人工区分
        assert(text(merged.spec), '请填写可辨认规格');
        const tid = key(s, 'type');
        // 新建档案默认在仓库内共享：买手已显式选择「新建规格档案」且界面说明可见范围，
        // 否则同事无法在候选里核对同名档案；可见范围仍由管理员 updateType 收窄
        t = { id: tid, code: `YP-${now().slice(0, 7).replace('-', '')}-${s.sequence}`, name: text(merged.name), spec: text(merged.spec), category: clone(merged.category), ownerId: current(s).id, visibility: NEW_TYPE_VISIBILITY, archived: false, nextUnit: 0 };
        s.types.push(t);
      }
      const sid = key(s, 'sample'); v = { id: sid, code: `SY-${s.sequence}`, typeId: t.id, submitterId: current(s).id, ownerId: current(s).id, status: 'pending', settled: false, createdAt: now(), shippedAt: '', receipt: null, deleted: false }; s.samples.unshift(v);
    } else if (fields.typeId) assert(fields.typeId === v.typeId, '现有寄样记录不能更换类型');
    Object.assign(v, data, { quantity: Number(merged.quantity), parcelId: p.id, carrier: p.carrier, trackingNo: p.trackingNo, updatedAt: now() });
    log(s, v, id ? '修改样品' : '新增样品', '保存公共样品资料'); return view(s, v);
  }),
  deleteSample: async (id) => transaction((s) => { const v = row(s, id); editable(s, v); assert(!v.deleted, '已归档'); v.deleted = true; v.deletedAt = now(); v.deletedBy = current(s).id; log(s, v, '软删除样品', '归档；库存、异常和历史保留'); }),
  // 规格档案的归档与可见范围：归档关闭新寄样选用，既有寄样、编号与库存归属不受影响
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
  shipSample: async (id) => transaction((s) => { const v = row(s, id); editable(s, v); assert(v.status === 'pending', '样品已寄出'); v.status = 'transit'; v.shippedAt = now(); log(s, v, '确认寄出', '包裹已寄出'); return view(s, v); }),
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
    entries.forEach((e, i) => { const v = row(s, ids[i]); assert(v.status === 'transit' && !v.settled, '该寄样已结算或尚未寄出'); assert(int(e.quantity) && Number(e.quantity) <= remaining(s, v), '本次实收不能超过待收数量，超收请补建记录'); assert(s.shelves.some((sh) => sh.id === text(e.shelfId)), '请选择有效货架'); if (Number(e.quantity) < remaining(s, v)) assert(text(e.note), '请填写少件说明'); });
    const result = entries.map((e, i) => {
      const v = row(s, ids[i]); const receipt = { id: key(s, 'receipt'), sampleId: v.id, quantity: Number(e.quantity), shelfId: text(e.shelfId), receiver: current(s).name, receivedAt: now(), note: text(e.note), commandId: text(commandId), commandBy: current(s).id };
      s.receipts.push(receipt); mint(s, v, receipt); v.receipt = receipt;
      if (received(s, v) === v.quantity) { v.settled = true; v.status = 'stored'; }
      else if (!s.exceptions.some((ex) => ex.sampleId === v.id && ex.kind === 'quantity' && ex.status === 'open')) newException(s, v, { kind: 'quantity', note: receipt.note, assigneeId: v.ownerId });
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
  addExceptionNote: async (id, note) => transaction((s) => { const e = s.exceptions.find((a) => a.id === id); assert(e && e.status === 'open' && (current(s).role === 'admin' || current(s).id === e.assigneeId), '无异常跟进权限'); assert(text(note), '请填写跟进说明'); e.notes.push({ note: text(note), actorId: current(s).id, actor: current(s).name, time: now() }); log(s, e.sampleId ? row(s, e.sampleId) : null, '异常跟进', text(note), e.parcelId); return exceptionView(s, e); }),
  resolveException: async (id, fields) => transaction((s) => {
    admin(s); const e = s.exceptions.find((a) => a.id === id); assert(e && e.status === 'open' && text(fields.resolution), '请选择未解决异常并填写处理结果'); assert(e.kind !== 'unclaimed' || e.sampleId, '请先关联认领记录');
    const v = e.sampleId ? row(s, e.sampleId) : null;
    if (fields.shortClose) { assert(e.kind === 'quantity' && v.status === 'transit' && !v.settled, '仅运输中的数量异常可短收结清'); v.settled = true; v.status = 'stored'; v.shortClosedAt = now(); v.shortCloseReason = text(fields.resolution); }
    if (e.kind === 'quantity') assert(v.settled, '请先补收齐或明确短收结清');
    Object.assign(e, { status: 'resolved', resolution: text(fields.resolution), resolvedAt: now(), resolvedBy: current(s).id }); log(s, v, '解决异常', e.resolution, e.parcelId); return exceptionView(s, e);
  }),
  openUnclaimedParcel: async (fields) => transaction((s) => { admin(s); const p = parcel(s, fields.carrier, fields.trackingNo); assert(!s.exceptions.some((e) => e.parcelId === p.id && e.kind === 'unclaimed' && e.status === 'open'), '该包裹已有待认领异常'); const e = newException(s, null, { ...fields, kind: 'unclaimed' }, p.id); return { parcel: p, exception: exceptionView(s, e) }; }),
  linkParcelException: async (id, sampleId) => transaction((s) => { admin(s); const e = s.exceptions.find((a) => a.id === id); const v = row(s, sampleId); assert(e && e.kind === 'unclaimed' && e.status === 'open' && !e.sampleId && v.parcelId === e.parcelId, '请选择该待认领包裹对应的寄样记录'); e.sampleId = v.id; log(s, v, '认领包裹', '关联寄样档案，仍需核收'); return exceptionView(s, e); }),
  addUser: async (fields) => transaction((s) => { admin(s); assert(text(fields.name) && ['buyer', 'admin'].includes(fields.role), '请填写姓名和有效角色'); const u = { id: key(s, 'user'), name: text(fields.name), role: fields.role, department: text(fields.department), active: true }; s.users.push(u); log(s, null, '新增人员', `${u.name} ${u.role}`); return u; }),
  handoverUser: async (sourceId, targetId) => transaction((s) => { admin(s); const source = s.users.find((u) => u.id === sourceId && u.active); const target = s.users.find((u) => u.id === targetId && u.active); assert(source && target && sourceId !== targetId && sourceId !== current(s).id, '请选择有效人员，不能停用当前身份'); assert(source.role !== 'admin' || s.users.filter((u) => u.active && u.role === 'admin').length > 1, '不能停用最后管理员'); s.samples.filter((v) => v.ownerId === sourceId).forEach((v) => { v.ownerId = targetId; }); s.exceptions.filter((e) => e.status === 'open' && e.assigneeId === sourceId).forEach((e) => { e.assigneeId = targetId; }); source.active = false; log(s, null, '人员停用并交接', `${source.name} → ${target.name}`); return snapshot(s); }),
  resolveCode: async (code) => {
    const s = db(); current(s); code = text(code).replace(/^SENCHE:(SAMPLE|SHELF|TYPE|UNIT):/, '');
    const v = s.samples.find((a) => a.code === code || a.id === code); const unit = s.units.find((a) => a.code === code || a.id === code);
    if (unit) {
      const source = s.samples.find((a) => a.id === unit.sampleId); const readerForUnit = current(s);
      if (source.deleted && readerForUnit.role !== 'admin') return null;
      // 单件扫码与寄样视图、货架扫码同一规则：无权查阅档案时不带出档案标识与带前缀的单件编号
      const hidden = typeFieldsHidden(s, unit.typeId, readerForUnit);
      return { kind: 'unit', sampleId: source.id, unitId: unit.id, units: clone([{ ...unit, code: hidden ? '' : unit.code, typeId: hidden ? '' : unit.typeId }]) };
    }
    if (v && code === v.id && (!v.deleted || current(s).role === 'admin')) return { kind: 'sample', sampleId: v.id };
    const t = s.types.find((a) => a.code === code || a.id === code); const shelf = s.shelves.find((a) => a.code === code || a.id === code || code === `senche://shelf/${a.id}`);
    // 私有档案不通过扫码扩大可见范围；归档档案仍按原编号可查，既有寄样、单件与库存归属不变
    if (t && !typeVisible(s, t)) return null;
    if (!t && !shelf) return v && (!v.deleted || current(s).role === 'admin') ? { kind: 'sample', sampleId: v.id } : null;
    const units = s.units.filter((a) => a.status === 'stored' && (t ? a.typeId === t.id : a.shelfId === shelf.id));
    // 货架视图也按可见字段过滤：无权查阅的档案不借货架扫码带出编号或寄样资料，本人归属仍可查
    const reader = current(s);
    const readable = (sample) => reader.role === 'admin' || sample.ownerId === reader.id ||
      typeVisible(s, s.types.find((a) => a.id === sample.typeId), reader);
    const result = { kind: t ? 'type' : 'shelf', units: clone(units.map((a) => {
      // 单件编号带档案编号前缀：与寄样视图同一规则，无权查阅时只留物理归属，不留档案标识
      const hidden = typeFieldsHidden(s, a.typeId, reader);
      return { id: a.id, code: hidden ? '' : a.code, typeId: hidden ? '' : a.typeId, shelfId: a.shelfId, status: a.status };
    })), samples: s.samples.filter((a) => (!a.deleted || current(s).role === 'admin') && readable(a) && (t ? a.typeId === t.id : units.some((un) => un.sampleId === a.id))).map((a) => view(s, a)) };
    if (t) { result.typeId = t.id; result.type = { ...t, stockQuantity: units.length }; } else result.shelfId = shelf.id;
    return result;
  },
  logScan: async (id) => transaction((s) => { const v = row(s, id); log(s, v, '扫码查询', '打开档案'); }),
  };
  return api;
}

module.exports = { text, assert, int, CATEGORIES, createWarehouseApi, validateState, snapshot, parcel, mint, key, current, typeShared, typeVisible, typeSelectable, typeCategory };
