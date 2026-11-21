// Frontend-only prototype. No network requests or real identity verification.
const STORAGE_KEY = 'senche.samples.prototype.v1';
const DRAFT_KEY = 'senche.samples.draft.v1';
const STATUSES = { pending: '待寄出', transit: '运输中', stored: '已入库' };
const USERS = [
  { id: 'buyer-lin', name: '林悦', role: 'buyer', department: '家居生活组' },
  { id: 'buyer-chen', name: '陈嘉', role: 'buyer', department: '食品选品组' },
  { id: 'admin', name: '周宁', role: 'admin', department: '样品间负责人' },
];
const CATEGORIES = [
  { name: '家居生活', children: ['杯壶器皿', '家纺收纳', '清洁日用'] },
  { name: '食品饮料', children: ['休闲零食', '茶饮冲调'] },
  { name: '个护美妆', children: ['身体护理', '护肤彩妆'] },
];
let memory;
const clone = (value) => JSON.parse(JSON.stringify(value));
const now = () => {
  const date = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};
function seed() {
  const specs = [
    ['轻量随行保温杯', '山野造物', 0, 0, 'pending', 'buyer-lin', 3, 'SF1438926057812', '28.50', '双层真空保温；轻量杯身；食品接触级内胆'],
    ['原味燕麦曲奇礼盒', '麦田食集', 1, 0, 'transit', 'buyer-chen', 6, 'SF1438926057836', '19.80', '整粒燕麦；独立小包装；下午茶分享装'],
    ['棉麻抽绳收纳袋', '素物生活', 0, 1, 'stored', 'buyer-lin', 4, 'YT7854901234561', '12.00', '天然棉麻；可重复使用；多尺寸组合'],
    ['白茶香氛洗手液', '植序', 2, 0, 'transit', 'buyer-lin', 2, 'JDV008329715602', '22.00', '绵密泡沫；清淡白茶香；按压泵头'],
    ['冷萃乌龙茶包', '见山茶事', 1, 1, 'stored', 'buyer-chen', 8, 'SF1438926057858', '16.50', '原叶三角茶包；冷泡热泡均可；便携独立装'],
    ['柔软云感洁面巾', '朴日', 0, 2, 'pending', 'buyer-lin', 5, 'YT7854901234588', '9.90', '加厚纹理；干湿两用；抽取便携'],
    ['积雪草舒缓面膜', '本初', 2, 1, 'transit', 'buyer-chen', 3, 'SF1438926057880', '32.00', '轻薄膜布；舒缓保湿；单片独立包装'],
    ['磨砂玻璃冷水壶', '山野造物', 0, 0, 'stored', 'buyer-lin', 2, 'SF1438926057891', '38.00', '高硼硅玻璃；大容量；耐冷热温差'],
  ];
  const samples = specs.map((s, index) => ({
    id: `sample-${index + 1}`, code: `YP-202611-${String(index + 1).padStart(4, '0')}`,
    name: s[0], brand: s[1], category: [CATEGORIES[s[2]].name, CATEGORIES[s[2]].children[s[3]]],
    status: s[4], ownerId: s[5], quantity: s[6], trackingNo: s[7], cost: s[8], sellingPoints: s[9],
    supplier: `${s[1]}供应商`, contact: '王女士 138 0000 8000', carrier: s[7].startsWith('SF') ? '顺丰速运' : (s[7].startsWith('YT') ? '圆通速递' : '京东物流'),
    description: '本轮选品样品，请签收时核对包装、规格与数量。', images: [],
    createdAt: `2026-11-${String(10 + index % 3).padStart(2, '0')} 10:30:00`,
    shippedAt: s[4] !== 'pending' ? '2026-11-12 14:20:00' : '',
    receipt: s[4] === 'stored' ? { shelfId: index === 4 ? 'shelf-b' : 'shelf-a', quantity: s[6], receiver: '周宁', receivedAt: '2026-11-13 09:15:00', note: '包装完好，数量一致' } : null,
    deleted: false,
  }));
  return {
    version: 1, userId: 'buyer-lin', sequence: 8, logSequence: 8,
    shelves: [{ id: 'shelf-a', name: 'A-01', area: '家居区', code: 'SHELF-A-01' }, { id: 'shelf-b', name: 'B-02', area: '食品区', code: 'SHELF-B-02' }, { id: 'shelf-c', name: 'C-01', area: '个护区', code: 'SHELF-C-01' }],
    samples,
    logs: samples.map((s, i) => ({ id: `log-${i + 1}`, sampleId: s.id, sampleName: s.name, action: '新增样品', actor: USERS.find((u) => u.id === s.ownerId).name, time: s.createdAt, detail: `提交 ${s.quantity} 件样品` })),
  };
}
function db() {
  if (!memory) {
    const saved = wx.getStorageSync(STORAGE_KEY);
    memory = saved && saved.version === 1 && Array.isArray(saved.samples) ? saved : seed();
  }
  return memory;
}
function persist() { wx.setStorageSync(STORAGE_KEY, clone(db())); }
function user() { return USERS.find((u) => u.id === db().userId); }
function active(id) { return db().samples.find((s) => s.id === id && !s.deleted); }
function canEdit(sample) { return user().role === 'admin' || sample.ownerId === user().id; }
function record(sample, action, detail) {
  const state = db();
  state.logSequence += 1;
  state.logs.unshift({ id: `log-${state.logSequence}`, sampleId: sample.id, sampleName: sample.name, action, actor: user().name, time: now(), detail });
}
function view(sample) {
  const copy = clone(sample);
  const owner = USERS.find((u) => u.id === copy.ownerId);
  copy.ownerName = owner.name;
  copy.statusLabel = STATUSES[copy.status];
  copy.statusTheme = { pending: 'warning', transit: 'primary', stored: 'success' }[copy.status];
  copy.canEdit = canEdit(copy);
  copy.canReceive = user().role === 'admin' && copy.status === 'transit';
  copy.shelfName = copy.receipt ? db().shelves.find((s) => s.id === copy.receipt.shelfId).name : '待分配';
  copy.icon = { 家居生活: 'shop', 食品饮料: 'gift', 个护美妆: 'heart' }[copy.category[0]] || 'image';
  copy.color = { 家居生活: 'blue', 食品饮料: 'orange', 个护美妆: 'green' }[copy.category[0]] || 'blue';
  copy.sensitiveVisible = user().role === 'admin';
  if (!copy.sensitiveVisible) { delete copy.cost; delete copy.contact; }
  return copy;
}
function snapshot() {
  const samples = db().samples.filter((s) => !s.deleted).map(view);
  return clone({
    user: user(), users: USERS, categories: CATEGORIES, samples,
    shelves: db().shelves.map((s) => ({ ...s, count: samples.filter((p) => p.receipt && p.receipt.shelfId === s.id).length })),
    counts: { total: samples.length, pending: samples.filter((s) => s.status === 'pending').length, transit: samples.filter((s) => s.status === 'transit').length, stored: samples.filter((s) => s.status === 'stored').length, mine: samples.filter((s) => s.ownerId === user().id).length },
    logs: db().logs.filter((l) => user().role === 'admin' || db().samples.some((s) => s.id === l.sampleId && s.ownerId === user().id)),
  });
}
function requireEdit(sample) {
  if (!sample || !canEdit(sample)) throw new Error('无样品操作权限');
}
function safeFields(fields) {
  const result = {};
  ['name', 'brand', 'category', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'].forEach((key) => { if (fields[key] !== undefined) result[key] = clone(fields[key]); });
  if (user().role === 'admin') ['cost', 'contact'].forEach((key) => { if (fields[key] !== undefined) result[key] = fields[key]; });
  return result;
}
function validate(fields) {
  if (!String(fields.name || '').trim() || !String(fields.supplier || '').trim() || !String(fields.trackingNo || '').trim()) throw new Error('请填写样品名称、厂家与快递单号');
  if (!Array.isArray(fields.category) || !CATEGORIES.some((c) => c.name === fields.category[0] && c.children.includes(fields.category[1]))) throw new Error('请选择样品分类');
  if (!Number.isInteger(Number(fields.quantity)) || Number(fields.quantity) < 1) throw new Error('数量应为正整数');
}
const api = {
  getSnapshot: async () => snapshot(),
  getSample: async (id) => {
    const sample = active(id);
    if (!sample) return null;
    return { sample: view(sample), logs: clone(db().logs.filter((l) => l.sampleId === id)), shelves: clone(db().shelves), user: clone(user()) };
  },
  switchUser: async (id) => {
    if (!USERS.some((u) => u.id === id)) throw new Error('未知演示身份');
    db().userId = id; persist(); return snapshot();
  },
  saveSample: async (fields, id) => {
    validate(fields);
    let sample;
    if (id) {
      sample = active(id); requireEdit(sample);
      Object.assign(sample, safeFields(fields), { updatedAt: now() });
      record(sample, '修改样品', '更新样品档案');
    } else {
      const state = db(); state.sequence += 1;
      const month = now().slice(0, 7).replace('-', '');
      sample = { ...safeFields(fields), id: `sample-${state.sequence}`, code: `YP-${month}-${String(state.sequence).padStart(4, '0')}`, ownerId: user().id, status: 'pending', createdAt: now(), shippedAt: '', receipt: null, deleted: false };
      state.samples.unshift(sample); record(sample, '新增样品', `提交 ${sample.quantity} 件样品`);
    }
    persist(); return view(sample);
  },
  deleteSample: async (id) => {
    const sample = active(id); requireEdit(sample);
    sample.deleted = true; record(sample, '删除样品', `移出样品库，保留编号 ${sample.code}`); persist();
    return { success: true };
  },
  shipSample: async (id) => {
    const sample = active(id); requireEdit(sample);
    if (sample.status === 'pending') { sample.status = 'transit'; sample.shippedAt = now(); record(sample, '确认寄出', `${sample.carrier} ${sample.trackingNo}`); persist(); }
    return view(sample);
  },
  receiveSamples: async (entries) => {
    if (user().role !== 'admin') throw new Error('仅管理员可确认入库');
    // Validate the whole batch before changing any sample.
    entries.forEach((entry) => {
      if (!active(entry.id)) throw new Error('样品不存在');
      if (!db().shelves.some((s) => s.id === entry.shelfId)) throw new Error('请选择货架');
      if (!Number.isInteger(Number(entry.quantity)) || Number(entry.quantity) < 1) throw new Error('实收数量应为正整数');
      if (active(entry.id).status === 'pending') throw new Error('样品尚未寄出');
    });
    const received = [];
    entries.forEach((entry) => {
      const sample = active(entry.id);
      if (sample.status !== 'transit') return;
      sample.status = 'stored';
      sample.receipt = { shelfId: entry.shelfId, quantity: Number(entry.quantity), receiver: user().name, receivedAt: now(), note: String(entry.note || '') };
      const shelf = db().shelves.find((s) => s.id === entry.shelfId);
      record(sample, '签收入库', `实收 ${entry.quantity} 件 · 货架 ${shelf.name}${entry.note ? ` · ${entry.note}` : ''}`);
      received.push(view(sample));
    });
    persist(); return received;
  },
  logScan: async (id) => { const sample = active(id); if (sample) { record(sample, '扫码查询', '扫描样品码，打开档案'); persist(); } return { success: true }; },
  getDraft: async () => clone(wx.getStorageSync(`${DRAFT_KEY}.${user().id}`) || null),
  saveDraft: async (fields) => { wx.setStorageSync(`${DRAFT_KEY}.${user().id}`, clone(fields)); return { success: true }; },
  clearDraft: async () => { wx.removeStorageSync(`${DRAFT_KEY}.${user().id}`); },
  reset: async () => { USERS.forEach((u) => wx.removeStorageSync(`${DRAFT_KEY}.${u.id}`)); memory = seed(); persist(); return snapshot(); },
};
module.exports = api;
