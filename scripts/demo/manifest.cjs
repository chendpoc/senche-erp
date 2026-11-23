// Fixed demo contract for scripts/demo. No network, no credentials, no real PII.
// Numbers here are the acceptance contract: generate.cjs replays real business
// commands and verify.cjs compares the resulting state against these values.

// Offline identity slots. Real OpenIDs are never committed; apply rebinds members
// from a local, git-ignored identities file (see README).
const IDENTITIES = {
  admin: 'demo-offline-admin-000000',
  buyerA: 'demo-offline-buyer-a-0000',
  buyerB: 'demo-offline-buyer-b-0000',
  disabled: 'demo-offline-disabled-000',
  outsider: 'demo-offline-outsider-0000',
};

const RUN_ID = 'demo-20261123';

// Members created through the real addUser command (admin is the bootstrap user).
const USERS = [
  { slot: 'admin', name: '周宁', role: 'admin', department: '样品间' },
  { slot: 'buyerA', name: '林悦', role: 'buyer', department: '家居生活组' },
  { slot: 'buyerB', name: '陈嘉', role: 'buyer', department: '食品选品组' },
  { slot: 'disabled', name: '苏晴', role: 'buyer', department: '食品选品组', disable: true },
];

// Configuration seed. The current cloud function has no shelf command, so shelves
// are seeded configuration (see docs/demo-data-package-design.md, gap G-03).
const SHELVES = [
  { id: 'shelf-a', name: 'A-01', area: '样品间', code: 'SHELF-A-01' },
  { id: 'shelf-b', name: 'B-02', area: '食品区', code: 'SHELF-B-02' },
  { id: 'shelf-c', name: 'C-01', area: '个护区', code: 'SHELF-C-01' },
];

// expected: contract values verified against the generated state.
// receipts is the ordered list of received quantities; units are unit-status counts.
const SCENARIOS = [
  {
    key: 'pending',
    name: '轻量随行保温杯',
    title: '待寄出',
    covers: ['建档', '待寄出'],
    owner: 'buyerA',
    expected: { status: 'pending', quantity: 3, receipts: [], settled: false, units: {}, shortfall: 0, unfilled: 3, openExceptions: 0 },
  },
  {
    key: 'transit',
    name: '原味燕麦曲奇礼盒',
    title: '在途待收',
    covers: ['寄出', '运单', '在途'],
    owner: 'buyerB',
    expected: { status: 'transit', quantity: 4, receipts: [], settled: false, units: {}, shortfall: 0, unfilled: 4, openExceptions: 0 },
  },
  {
    key: 'partial',
    name: '棉麻抽绳收纳袋',
    title: '分次到货（首批 2 件）',
    covers: ['部分到货', '少量说明', '待收'],
    owner: 'buyerA',
    expected: { status: 'transit', quantity: 5, receipts: [2], settled: false, units: { stored: 2 }, shortfall: 0, unfilled: 3, openExceptions: 1 },
  },
  {
    key: 'stored',
    name: '磨砂玻璃冷水壶',
    title: '全收在库（两库位）',
    covers: ['分次收货', '单件编号', '库位'],
    owner: 'admin',
    expected: { status: 'stored', quantity: 4, receipts: [2, 2], settled: true, units: { stored: 4 }, shortfall: 0, openExceptions: 0, shelfSpread: 2 },
  },
  {
    key: 'consumed',
    name: '白茶香氛洗手液',
    title: '已领用并跟进异常',
    covers: ['领用', '异常跟进'],
    owner: 'buyerA',
    expected: { status: 'stored', quantity: 3, receipts: [3], settled: true, units: { stored: 2, consumed: 1 }, shortfall: 0, openExceptions: 1 },
  },
  {
    key: 'short',
    name: '冷萃乌龙茶包',
    title: '短少结清（申报 5 / 实收 4）',
    covers: ['短少', '短收结案'],
    owner: 'buyerB',
    expected: { status: 'stored', quantity: 5, receipts: [4], settled: true, units: { stored: 4 }, shortfall: 1, unfilled: 0, openExceptions: 0 },
  },
  {
    key: 'dispose',
    name: '积雪草舒缓面膜',
    title: '退样与报废',
    covers: ['退样', '报废', '库存变化'],
    owner: 'buyerA',
    expected: { status: 'stored', quantity: 3, receipts: [3], settled: true, units: { stored: 1, returned: 1, scrapped: 1 }, shortfall: 0, openExceptions: 0 },
  },
  {
    key: 'archived',
    name: '柔软云感洁面巾',
    title: '已归档并保留异常追溯',
    covers: ['异常登记', '异常结案', '归档'],
    owner: 'buyerB',
    expected: { status: 'stored', quantity: 2, receipts: [2], settled: true, units: { stored: 2 }, shortfall: 0, openExceptions: 0, deleted: true, resolvedExceptions: 1 },
  },
];

// A parcel nobody filed a sample for.
const UNCLAIMED = {
  key: 'unclaimed',
  title: '待认领包裹',
  carrier: '圆通速递',
  trackingNo: 'YT-DEMO-9001',
  note: '收到无寄样档案的包裹，外箱破损，待认领',
};

// Statuses this schema cannot represent honestly today. Never fabricated; reported
// to the parent issue instead (docs/demo-data-package-design.md, section 6).
const UNSUPPORTED = [
  { key: 'arrival', label: '结案后补到 / 有效到货六数', blockedBy: 'arrivals[]、arrivalCommands、shortCloseSnapshot 尚未进入 main（CDPF-12 / PR #5）' },
  { key: 'lend', label: '借出 / 归还', blockedBy: '无独立借还模型与命令；不得用领用冒充' },
  { key: 'images', label: '样品图片', blockedBy: '需授权目标环境真实上传取得 fileID；不得用公网占位图' },
  { key: 'shelf', label: '运行时新建库位', blockedBy: '无库位命令；本次以配置种子提供 3 个库位' },
  { key: 'move', label: '移位', blockedBy: '无移位命令；本次不提供' },
];

module.exports = { IDENTITIES, RUN_ID, USERS, SHELVES, SCENARIOS, UNCLAIMED, UNSUPPORTED };
