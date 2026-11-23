// Offline verification of a generated demo payload: schema validity, the manifest
// contract per scenario, cross-reference integrity, the six arrival numbers,
// privacy scan, and the 384 KiB capacity budget.
// A failed check is a hard failure; nothing here writes to any target.

const { createHash } = require('node:crypto');
const { validateState } = require('../../cloudfunctions/sencheWarehouse/warehouse');
const { SCENARIOS, USERS, SHELVES, UNSUPPORTED, RUN_ID } = require('./manifest.cjs');

const LIMIT = 384 * 1024;
const GATE = 0.75;
const SECTIONS = ['samples', 'units', 'logs', 'commands', 'receipts', 'exceptions', 'parcels', 'types', 'shelves'];

function parsePayload(text, source) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} 不是有效 JSON：${error.message}`);
  }
  if (!data || typeof data.state !== 'object' || !data.state) throw new Error(`${source} 缺少 state`);
  return data;
}

const bytes = (value) => Buffer.byteLength(typeof value === 'string' ? value : JSON.stringify(value), 'utf8');
const UNIT_STATUSES = ['stored', 'consumed', 'returned', 'scrapped'];
// Canonical key order so a contract value and a computed value compare equal.
const statusCounts = (units) => {
  const counts = units.reduce((acc, unit) => {
    acc[unit.status] = (acc[unit.status] || 0) + 1;
    return acc;
  }, {});
  return UNIT_STATUSES.reduce((acc, status) => {
    if (counts[status]) acc[status] = counts[status];
    return acc;
  }, {});
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 六数：申报 / 实收 / 短少 / 有效到货 / 未补足 / 超出待处理。
// 短少 only exists once a receipt has been settled short; before that the gap is
// 未补足（待收）. arrivals[] does not exist in the current schema, so 有效到货
// equals 实收 and 超出待处理 must stay 0. Once CDPF-12 lands this function must
// read arrivals instead of receipts; see gap G-01.
function sixNumbers(state, sampleId) {
  const sample = state.samples.find((v) => v.id === sampleId);
  if (!sample) return null;
  const received = state.receipts.filter((r) => r.sampleId === sampleId).reduce((n, r) => n + Number(r.quantity), 0);
  const gap = Math.max(0, sample.quantity - received);
  return {
    declared: sample.quantity,
    received,
    shortfall: sample.settled ? gap : 0,
    effectiveArrivals: received,
    unfilled: sample.settled ? 0 : gap,
    overReceived: Math.max(0, received - sample.quantity),
    settled: sample.settled,
    archived: Boolean(sample.deleted),
  };
}

function summarize(state) {
  return {
    users: state.users.length,
    activeUsers: state.users.filter((u) => u.active).length,
    admins: state.users.filter((u) => u.active && u.role === 'admin').length,
    buyers: state.users.filter((u) => u.active && u.role === 'buyer').length,
    shelves: state.shelves.length,
    types: state.types.length,
    parcels: state.parcels.length,
    samples: state.samples.length,
    activeSamples: state.samples.filter((v) => !v.deleted).length,
    archivedSamples: state.samples.filter((v) => v.deleted).length,
    receipts: state.receipts.length,
    units: state.units.length,
    unitStatus: statusCounts(state.units),
    stock: state.units.filter((u) => u.status === 'stored').length,
    exceptions: state.exceptions.length,
    openExceptions: state.exceptions.filter((e) => e.status === 'open').length,
    resolvedExceptions: state.exceptions.filter((e) => e.status === 'resolved').length,
    logs: state.logs.length,
    commands: Object.keys(state.commands || {}).length,
  };
}

function budget(text, data) {
  const total = bytes(text);
  const sectionBytes = {};
  SECTIONS.forEach((key) => { sectionBytes[key] = bytes(data.state[key]); });
  ['members', 'createRequests', 'demo'].forEach((key) => { if (data[key] !== undefined) sectionBytes[key] = bytes(data[key]); });
  return {
    total,
    limit: LIMIT,
    gate: Math.round(LIMIT * GATE),
    percentOfLimit: Number(((total / LIMIT) * 100).toFixed(1)),
    percentOfGate: Number(((total / (LIMIT * GATE)) * 100).toFixed(1)),
    headroomToGate: Math.round(LIMIT * GATE) - total,
    sectionBytes,
    withinGate: total <= LIMIT * GATE,
  };
}

function verify(text, { ledger } = {}) {
  const data = parsePayload(text, '种子 payload');
  const state = validateState(data.state);
  const checks = [];
  const add = (name, expected, actual) => checks.push({ name, expected, actual, ok: same(expected, actual) });

  // Schema facts the demo relies on.
  add('demo 标识存在', true, Boolean(data.demo && data.demo.runId === RUN_ID && data.demo.digest));
  add('成员映射与人员一一对应', state.users.length, Object.keys(data.members).length);
  add('活跃管理员唯一', 1, state.users.filter((u) => u.active && u.role === 'admin').length);
  add('库位配置', SHELVES.map((s) => s.id), state.shelves.map((s) => s.id));

  // Per-scenario contract from the manifest.
  for (const scenario of SCENARIOS) {
    const entry = ledger && ledger[scenario.key];
    const sample = entry
      ? state.samples.find((v) => v.id === entry.sampleId)
      : state.samples.find((v) => v.name === scenario.name);
    if (!sample) { add(`${scenario.key}: 样品存在`, true, false); continue; }
    const receipts = state.receipts.filter((r) => r.sampleId === sample.id).map((r) => r.quantity);
    const units = state.units.filter((u) => u.sampleId === sample.id);
    const expected = scenario.expected;
    const owner = USERS.find((u) => u.slot === scenario.owner);
    add(`${scenario.key}: 负责人`, owner.name, state.users.find((u) => u.id === sample.ownerId).name);
    add(`${scenario.key}: 状态`, expected.status, sample.status);
    add(`${scenario.key}: 申报数量`, expected.quantity, sample.quantity);
    add(`${scenario.key}: 分次收货`, expected.receipts, receipts);
    add(`${scenario.key}: 结算`, expected.settled, sample.settled);
    add(`${scenario.key}: 单件状态`, expected.units, statusCounts(units));
    add(`${scenario.key}: 归档`, Boolean(expected.deleted), Boolean(sample.deleted));
    add(`${scenario.key}: 开放异常`, expected.openExceptions, state.exceptions.filter((e) => e.sampleId === sample.id && e.status === 'open').length);
    if (expected.resolvedExceptions !== undefined) {
      add(`${scenario.key}: 已结异常`, expected.resolvedExceptions, state.exceptions.filter((e) => e.sampleId === sample.id && e.status === 'resolved').length);
    }
    if (expected.shelfSpread) add(`${scenario.key}: 库位分布`, expected.shelfSpread, new Set(units.map((u) => u.shelfId)).size);
    add(`${scenario.key}: 短少数`, expected.shortfall, sixNumbers(state, sample.id).shortfall);
    if (expected.unfilled !== undefined) add(`${scenario.key}: 未补足`, expected.unfilled, sixNumbers(state, sample.id).unfilled);
    add(`${scenario.key}: 追溯日志`, true, state.logs.some((l) => l.sampleId === sample.id));
  }

  // Referential and numbering invariants beyond validateState.
  const typeById = new Map(state.types.map((t) => [t.id, t]));
  const badUnitNumber = state.units.filter((u) => {
    const type = typeById.get(u.typeId);
    return !type || !new RegExp(`^${type.code}-\\d{5}$`).test(u.code);
  });
  add('单件编号规则', 0, badUnitNumber.length);
  const receiptTotal = state.receipts.reduce((n, r) => n + Number(r.quantity), 0);
  add('单件数等于实收合计', receiptTotal, state.units.length);
  add('类型序号等于已建单件', true, state.types.every((t) => t.nextUnit === state.units.filter((u) => u.typeId === t.id).length));
  add('开放异常均有负责人', true, state.exceptions.filter((e) => e.status === 'open').every((e) => state.users.some((u) => u.id === e.assigneeId && u.active)));
  add('停用成员已交接', true, state.users.filter((u) => !u.active).every((u) => !state.samples.some((v) => v.ownerId === u.id)));

  // Six numbers for every traceable sample, as demo evidence.
  const six = state.samples.map((v) => ({ code: v.code, name: v.name, ...sixNumbers(state, v.id) }));

  // Privacy: no mainland mobile numbers or e-mail addresses in seeded data.
  // 32+ char hex runs are identifier digests (member keys, demo digest) that can
  // contain digit sequences by chance; strip them before scanning.
  const prose = text.replace(/[a-f0-9]{32,}/g, '');
  const pii = [];
  if (/1[3-9]\d{9}/.test(prose)) pii.push('疑似手机号');
  if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(prose)) pii.push('疑似邮箱');
  add('隐私扫描', [], pii);

  const capacity = budget(text, data);
  add('容量在 75% 准入线内', true, capacity.withinGate);

  return {
    ok: checks.every((c) => c.ok),
    checks,
    summary: summarize(state),
    six,
    capacity,
    demo: data.demo,
    unsupported: UNSUPPORTED,
  };
}

// Rebind the offline identity slots to real OpenIDs without touching business data.
// Used by apply; never called with committed credentials.
function rebindMembers(text, identities) {
  const data = parsePayload(text, '种子 payload');
  const { IDENTITIES } = require('./manifest.cjs');
  const missing = Object.keys(IDENTITIES).filter((slot) => slot !== 'outsider' && !identities[slot]);
  if (missing.length) throw new Error(`缺少身份槽位映射：${missing.join(', ')}`);
  const userBySlot = {};
  USERS.forEach((user) => { userBySlot[user.slot] = user.name; });
  const byName = new Map(data.state.users.map((u) => [u.name, u.id]));
  const members = {};
  Object.entries(identities).forEach(([slot, openId]) => {
    if (slot === 'outsider') return;
    const name = userBySlot[slot];
    const userId = byName.get(name);
    if (!userId) throw new Error(`种子中没有身份槽位 ${slot} 对应的人员`);
    members[createHash('sha256').update(openId).digest('hex')] = userId;
  });
  data.members = members;
  return JSON.stringify(data);
}

// Reset is scoped: only a document carrying this run's demo marker, and only when
// the current document introduces no foreign business entities, may be restored to
// the seed snapshot. Audit and receipts are snapshotted before write, never deleted.
function resetPreview({ currentText, seedText }) {
  const current = parsePayload(currentText, '当前目标文档');
  const seed = parsePayload(seedText, '种子 payload');
  const before = summarize(current.state);
  const after = summarize(seed.state);
  const seedIds = new Set(seed.state.samples.map((v) => v.id));
  const seedCodes = new Set(seed.state.samples.map((v) => v.code));
  const foreign = current.state.samples.filter((v) => !seedIds.has(v.id) && !seedCodes.has(v.code));
  const reasons = [];
  if (!current.demo || current.demo.runId !== seed.demo.runId) reasons.push('目标文档没有本次 run 的 demo 标识，拒绝重置');
  if (foreign.length) reasons.push(`目标文档含 ${foreign.length} 条非本批样品（${foreign.map((v) => v.code).join('、')}），拒绝自动重置`);
  return {
    allowed: reasons.length === 0,
    reasons,
    mode: 'restore-seed-snapshot',
    before,
    after,
    preservedMembers: Object.keys(current.members || {}).length,
    backupRequired: true,
    keepsAudit: true,
    note: '重置只把本批演示文档恢复到固定快照，不按名称扫库、不全库清空、不删除日志与回执。',
  };
}

module.exports = { verify, summarize, sixNumbers, budget, resetPreview, rebindMembers, parsePayload, LIMIT, GATE };
