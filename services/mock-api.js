// Local persistent prototype only; no real authentication or remote backend.
const STORAGE_KEY = 'senche.samples.prototype.v1.4';
const OLD_KEY = 'senche.samples.prototype.v1';
const DRAFT_KEY = 'senche.samples.draft.v1';
const USERS = [
  { id: 'buyer-lin', name: '林悦', role: 'buyer', department: '家居生活组' },
  { id: 'buyer-chen', name: '陈嘉', role: 'internalBuyer', department: '食品选品组' },
  { id: 'admin', name: '周宁', role: 'admin', department: '样品间负责人' },
];
// 本地存档与回包都要完整序列化：解析失败时按数据损坏报错，不能静默变成 undefined
function clone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { throw new Error('本地数据格式异常，请保留数据并联系管理员'); }
}
function seedV1() {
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
let memory;
function importV1(old, freshDemo = false) {
  assert(old && old.version === 1 && Array.isArray(old.samples) && Array.isArray(old.shelves) && Array.isArray(old.logs), '旧数据格式无效，未覆盖原数据');
  const s = { version: 1.4, sequence: Math.max(Number(old.sequence) || 0, 100), logSequence: Number(old.logSequence) || 0, userId: old.userId, users: USERS.map((u) => ({ ...u, role: !freshDemo && u.role === 'internalBuyer' ? 'buyer' : u.role, active: true })), shelves: clone(old.shelves), samples: [], types: [], parcels: [], receipts: [], units: [], exceptions: [], logs: clone(old.logs), commands: {} };
  const ids = new Set();
  old.samples.forEach((v) => {
    assert(v && text(v.id) && !ids.has(v.id) && text(v.code) && int(v.quantity) && ['pending', 'transit', 'stored'].includes(v.status) && USERS.some((u) => u.id === v.ownerId) && Array.isArray(v.category), '旧样品数据无效，未覆盖原数据');
    ids.add(v.id);
    assert(!s.types.some((t) => t.code === v.code), '旧编号重复，未覆盖原数据');
    const t = { id: key(s, 'type'), code: v.code, name: v.name, nextUnit: 0 };
    s.types.push(t);
    const p = parcel(s, v.carrier, v.trackingNo);
    const sample = { ...clone(v), typeId: t.id, parcelId: p.id, submitterId: v.ownerId, quantity: Number(v.quantity), settled: v.status === 'stored' };
    s.samples.push(sample);
    if (v.receipt) {
      assert(v.status === 'stored' && int(v.receipt.quantity) && s.shelves.some((sh) => sh.id === v.receipt.shelfId), '旧收货记录无效，未覆盖原数据');
      const receipt = { ...clone(v.receipt), id: key(s, 'receipt'), sampleId: v.id };
      s.receipts.push(receipt); mint(s, sample, receipt);
    } else assert(v.status !== 'stored', '旧入库记录缺失，未覆盖原数据');
  });
  assert(s.users.some((u) => u.id === s.userId), '旧身份无效，未覆盖原数据');
  return s;
}
function db() {
  if (!memory) {
    const saved = wx.getStorageSync(STORAGE_KEY);
    if (saved) {
      assert(saved.version === 1.4 && ['users', 'samples', 'types', 'parcels', 'receipts', 'units', 'exceptions', 'logs', 'shelves'].every((k) => Array.isArray(saved[k])) && saved.commands, '本地数据格式无效，请保留数据并联系管理员');
      memory = clone(validateState(saved));
    } else {
      const legacy = wx.getStorageSync(OLD_KEY);
      const candidate = legacy ? importV1(legacy) : importV1(seedV1(), true);
      validateState(candidate); wx.setStorageSync(STORAGE_KEY, clone(candidate)); memory = candidate;
    }
  }
  return memory;
}
const { text, assert, int, CATEGORIES, createWarehouseApi, canReadSample, validateState, snapshot, parcel, mint, key, current } = require('../cloudfunctions/sencheWarehouse/warehouse');
const persist = (state) => { wx.setStorageSync(STORAGE_KEY, clone(state)); memory = state; };
const api = createWarehouseApi(db, persist);
function localDraftKey(expected) {
  const user = current(db());
  if (expected && expected.user?.id !== user.id) {
    throw Object.assign(new Error('当前账号已变化，请重新打开填报页'), { code: 'SCOPE' });
  }
  return `${DRAFT_KEY}.${user.id}` + (expected?.draftTypeId ? '.batch.' + encodeURIComponent(expected.draftTypeId) : '');
}
// 本地原型的样品码令牌派生：无随机数来源，按编号确定性生成 32 位小写十六进制（仅本地原型，不是安全随机）
function localQrToken(sampleId) {
  const source = 'senche-local-sample-qr:' + sampleId;
  const parts = [];
  let hash = 0x811c9dc5;
  for (let round = 0; round < 4; round += 1) {
    for (let index = 0; index < source.length; index += 1) {
      hash = (hash ^ source.charCodeAt(index)) >>> 0;
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hash = (hash ^ (hash >>> 13)) >>> 0;
    hash = Math.imul(hash, 0x5bd1e995) >>> 0;
    hash = (hash ^ (hash >>> 15)) >>> 0;
    parts.push(hash.toString(16).padStart(8, '0'));
  }
  return parts.join('');
}
const plainResolveCode = api.resolveCode;
// 页面按错误码区分「确定未落账」与「结果未知」，本地实现沿用云函数 handler 的同一套映射
const PASS_THROUGH_CODES = new Set(['RECEIPT_CONFLICT']);
Object.keys(api).forEach((action) => {
  const fn = api[action];
  api[action] = async (...args) => {
    try { return await fn(...args); } catch (error) {
      if (error && !PASS_THROUGH_CODES.has(error.code)) error.code = 'REJECTED';
      throw error;
    }
  };
});
Object.assign(api, {
  // 本地原型没有供应商凭据，也不保存示例轨迹：明确报「未开通」，避免示例或本地数据被当成实时查询结果。
  // 可见范围与云端同一判定，只有管理员与寄样人自己可以查这一票。
  queryTracking: async (sampleId) => {
    const state = db(); const user = current(state);
    const sample = state.samples.find((row) => row.id === sampleId);
    if (!canReadSample(sample, user)) {
      throw Object.assign(new Error('样品已归档或不存在'), { code: 'REJECTED' });
    }
    if (user.role !== 'admin' && (sample.handoverPending || sample.ownerId !== user.id || sample.submitterId !== user.id)) {
      throw Object.assign(new Error('仅寄样人或管理员可查询该票物流'), { code: 'REJECTED' });
    }
    if (sample.deliveryMode === 'onsite') throw Object.assign(new Error('现场交样无运单'), { code: 'NO_TRACKING' });
    throw Object.assign(new Error('物流服务尚未开通，请联系管理员'), { code: 'PROVIDER_NOT_CONFIGURED' });
  },
  // 本地原型没有服务端的随机数来源：按样品编号派生固定令牌，同一记录反复打开得到同一个码，
  // 且不落库（令牌映射属云函数文档层，不属 state）。条码格式与云端发码一致：SENCHE:SQ1:<32 位小写十六进制>
  getOrCreateSampleQr: async (sampleId) => {
    const state = db(); const user = current(state);
    const sample = state.samples.find((row) => row.id === sampleId);
    if (!canReadSample(sample, user)) throw new Error('样品已归档或不存在');
    return { payload: 'SENCHE:SQ1:' + localQrToken(sampleId), created: false };
  },
  // 本地原型沿用云端规则：形如新码的输入只按令牌解析，坏码与无权一律查无可见记录，不落回旧编号搜索
  resolveCode: async (code) => {
    const scanned = String(code === undefined || code === null ? '' : code).trim();
    if (!/^SENCHE:SQ/i.test(scanned)) return plainResolveCode(scanned);
    if (!/^SENCHE:SQ1:[0-9a-f]{32}$/.test(scanned)) return null;
    const state = db(); const user = current(state);
    const sample = state.samples.find((row) => 'SENCHE:SQ1:' + localQrToken(row.id) === scanned);
    return canReadSample(sample, user) ? { kind: 'sample', sampleId: sample.id } : null;
  },
  // 本地原型也下发范围与协议标识：页面在每个建档动作前会确认，缺失时按旧版云函数处理
  getSnapshot: async () => {
    const state = db(); const user = current(state);
    return { ...snapshot(state), demoPersonas: state.users.filter(person => person.active).map(({ id, name, role }) => ({ id, name, role })), workspace: { id: '0000000000000000', memberId: user.id, accountId: '0'.repeat(64) }, createProtocol: 2, createPaused: false };
  },
  uploadSheet: async (change) => ({ name: change.name, fileId: change.path }),
  switchUser: async (id) => {
    const state = clone(db()); current(state);
    if (!state.users.some((user) => user.id === id && user.active)) throw new Error('该身份不存在或已停用');
    state.userId = id; persist(state); return snapshot(state);
  },
  getDraft: async (expected) => clone(wx.getStorageSync(localDraftKey(expected)) || null),
  cacheBatchDraft: (fields, expected) => wx.setStorageSync(localDraftKey(expected), clone(fields)),
  saveDraft: async (fields, expected) => { wx.setStorageSync(localDraftKey(expected), clone(fields)); return { success: true }; },
  clearDraft: async (expected) => {
    const key = localDraftKey(expected);
    try { wx.removeStorageSync(key); }
    catch { throw Object.assign(new Error('无法清理本机草稿'), { code: 'DRAFT_STORAGE' }); }
  },
  // `admin` 不是 warehouse 的导出：这里用同一判定的等价写法，顺手清掉基线条目里记录的 no-undef
  reset: async () => { const s = db(); assert(current(s).role === 'admin', '仅管理员可操作'); const next = importV1(seedV1(), true); next.userId = 'admin'; wx.setStorageSync(STORAGE_KEY, clone(next)); memory = next; return snapshot(next); },
});
// 建档写入的回包同样带本轮范围：页面在落地前会核对
const plainSaveSample = api.saveSample;
api.saveSample = async (...args) => {
  const result = await plainSaveSample(...args);
  const { workspace } = await api.getSnapshot();
  return { ...result, scope: workspace, createProtocol: 2 };
};
module.exports = api;
