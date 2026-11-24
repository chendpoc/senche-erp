/**
 * 跨实例额度、同票租约与独立额度文档的离线回归（CDPF-26 接线批次修订）。
 *
 * 两层：`limiter.ts` 是纯函数判定（形状、窗口、冷却、容量、供应商总额度），
 * `quota-store.ts` 是「读快照 → 判定 → CAS 提交」的放行流程。这里用本地替身存储验证
 * 与集合实现相同的语义：并发放行只有一次出站、CAS 冲突重读重判、存储异常与容量不足失败关闭。
 */
import type {
  AdmitResult, LimiterModule, MemoryQuotaStore, QuotaLimits, QuotaRecord, QuotaStoreModule, TrackingQuota,
} from '../cloudfunctions/sencheWarehouse/tracking/types.ts';

const test = require('node:test');
const assert = require('node:assert/strict');
const limiter: LimiterModule = require('../cloudfunctions/sencheWarehouse/tracking/limiter.ts');
const storeModule: QuotaStoreModule = require('../cloudfunctions/sencheWarehouse/tracking/quota-store.ts');

const { LIMITS, readLimits, readTrackingQuota, admitTrackingQuery } = limiter;
const { createMemoryQuotaStore, reserveQuota } = storeModule;
const NOW = Date.parse('2026-11-24T10:00:00.000Z');
const empty = (): TrackingQuota => ({ leases: {}, members: {}, provider: { day: '', dayCount: 0, month: '', monthCount: 0 } });
const admitted = (result: AdmitResult): result is { admitted: true; quota: TrackingQuota } => result.admitted;
const rejection = (result: AdmitResult): Extract<AdmitResult, { admitted: false }> => {
  if (result.admitted) throw new Error('期望被拒绝，实际放行');
  return result;
};
const limits = (overrides: Partial<QuotaLimits> = {}): QuotaLimits => ({ ...LIMITS, ...overrides });
const reserve = (store: MemoryQuotaStore, ticket: string, member: string, now: number, custom?: Partial<QuotaLimits>) =>
  reserveQuota({ store, ticket, member, now, limits: limits(custom) });

test('合法初始状态是空额度，损坏的持久记录判为不可用而不是空额度', () => {
  assert.deepEqual(readTrackingQuota(undefined), empty());
  assert.deepEqual(readTrackingQuota(null), empty());
  assert.deepEqual(readTrackingQuota(empty()), empty());
  assert.deepEqual(readTrackingQuota({
    leases: { 'parcel-1': { until: NOW + 1000 } },
    members: { 'buyer-1': { from: NOW - 1000, count: 3 } },
    provider: { day: '2026-11-24', dayCount: 7, month: '2026-11', monthCount: 70 },
  }), {
    leases: { 'parcel-1': { until: NOW + 1000 } },
    members: { 'buyer-1': { from: NOW - 1000, count: 3 } },
    provider: { day: '2026-11-24', dayCount: 7, month: '2026-11', monthCount: 70 },
  });
  for (const raw of [
    'nope', [], {}, { ...empty(), leases: null }, { ...empty(), provider: null },
    { ...empty(), leases: { 'parcel-1': { until: String(NOW + 1000) } } },
    { ...empty(), leases: [] },
    { ...empty(), members: { 'buyer-1': { from: NOW, count: -1 } } },
    { ...empty(), members: { 'buyer-1': { from: 'x', count: 1 } } },
    { ...empty(), provider: { day: '2026-11-24', dayCount: '1', month: '2026-11', monthCount: 1 } },
    { ...empty(), provider: { day: '2026-02-30', dayCount: 1, month: '2026-02', monthCount: 1 } },
    { ...empty(), provider: { day: '2026-11-24', dayCount: 1, month: '2026-10', monthCount: 1 } },
    { ...empty(), provider: { day: '', dayCount: 3, month: '', monthCount: 0 } },
  ]) {
    assert.throws(() => readTrackingQuota(raw), { code: 'INVALID_QUOTA' }, `应拒绝 ${JSON.stringify(raw)}`);
  }
});

test('损坏的租约记录拒绝出站，且不覆盖原始记录', async () => {
  const corrupt = {
    leases: { 'parcel-1': { until: String(NOW + 30 * 60 * 1000) } },
    members: {}, provider: { ...empty().provider },
  };
  const store = createMemoryQuotaStore(corrupt, { revision: 7 });
  assert.deepEqual(await reserve(store, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });
  assert.deepEqual(await store.read(), { revision: 7, quota: corrupt }, '坏记录原样保留，留给人工排查');
});

test('损坏的供应商计数拒绝出站，不会把已到顶的日额度重置掉', async () => {
  const corrupt = { leases: {}, members: {}, provider: { day: '2026-11-24', dayCount: '1', month: '2026-11', monthCount: 1 } };
  const store = createMemoryQuotaStore(corrupt, { revision: 7 });
  assert.deepEqual(await reserve(store, 'parcel-2', 'buyer-2', NOW, { providerDailyLimit: 1 }), {
    admitted: false, reason: 'UNAVAILABLE',
  });
  assert.deepEqual(await store.read(), { revision: 7, quota: corrupt });
});

test('只有未创建的额度文档可首次初始化，已存在但缺失额度的文档不写入', async () => {
  const missing = createMemoryQuotaStore();
  assert.deepEqual(await missing.read(), { revision: 0, quota: null });
  assert.deepEqual(await reserve(missing, 'parcel-1', 'buyer-1', NOW), { admitted: true, revision: 1 });
  assert.equal(missing.snapshot().quota.provider.dayCount, 1);

  const damaged = createMemoryQuotaStore(null, { revision: 7 });
  assert.deepEqual(await reserve(damaged, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });
  assert.deepEqual(await damaged.read(), { revision: 7, quota: null });
});

test('放行时同时写入同票租约、成员计数与供应商用量，且不改动传入的额度', () => {
  const quota = empty();
  const result = admitTrackingQuery({ quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(result.admitted, true);
  if (!admitted(result)) return;
  assert.deepEqual(result.quota, {
    leases: { 'parcel-1': { until: NOW + LIMITS.ticketCooldownMs } },
    members: { 'buyer-1': { from: NOW, count: 1 } },
    provider: { day: '2026-11-24', dayCount: 1, month: '2026-11', monthCount: 1 },
  });
  // 纯函数：判定失败要用调用方重读的旧状态重算，不能被上一次判定污染
  assert.deepEqual(quota, empty());
});

test('同票在冷却期内一律拒绝，并给出还要等多少秒', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!admitted(first)) return;
  const again = rejectOf(admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW + 60_000 }));
  assert.deepEqual(again, {
    admitted: false,
    reason: 'RATE_LIMITED',
    retryAfterSeconds: Math.ceil((LIMITS.ticketCooldownMs - 60_000) / 1000),
  });
  // 租约按票而不是按人：同一票换个人查也挡住，供应商侧的间隔是按票算的
  assert.equal(admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-2', now: NOW }).admitted, false);
});

test('冷却到期后同一票可以再查', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!admitted(first)) return;
  const later = NOW + LIMITS.ticketCooldownMs + 1;
  const reopened = admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: later });
  assert.equal(reopened.admitted, true);
  if (!admitted(reopened)) return;
  assert.deepEqual(reopened.quota.leases, { 'parcel-1': { until: later + LIMITS.ticketCooldownMs } });
});

test('成员窗口内超过次数上限后拒绝，窗口滑动后恢复', () => {
  let quota = empty();
  for (let index = 0; index < LIMITS.memberWindowCount; index += 1) {
    const result = admitTrackingQuery({ quota, ticket: `parcel-${index}`, member: 'buyer-1', now: NOW });
    assert.equal(result.admitted, true, `第 ${index + 1} 次应放行`);
    if (!admitted(result)) return;
    quota = result.quota;
  }
  const blocked = rejection(admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-1', now: NOW + 1000 }));
  assert.equal(blocked.reason, 'RATE_LIMITED');
  assert.equal(blocked.reason === 'RATE_LIMITED' ? blocked.retryAfterSeconds : 0, Math.ceil((LIMITS.memberWindowMs - 1000) / 1000));
  // 别人的窗口不受影响：限流按成员算，一个人打满不挡住同事
  assert.equal(admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-2', now: NOW + 1000 }).admitted, true);
  // 窗口过期后重新从 1 计数
  const afterWindow = admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-1', now: NOW + LIMITS.memberWindowMs });
  assert.equal(afterWindow.admitted, true);
  if (!admitted(afterWindow)) return;
  assert.deepEqual(afterWindow.quota.members['buyer-1'], { from: NOW + LIMITS.memberWindowMs, count: 1 });
});

test('被拒绝的调用不占用成员额度、不延长冷却，也不推进供应商用量', () => {
  const first = admitTrackingQuery({ quota: empty(), ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(first.admitted, true);
  if (!admitted(first)) return;
  const before = JSON.stringify(first.quota);
  admitTrackingQuery({ quota: first.quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW + 1000 });
  assert.equal(JSON.stringify(first.quota), before);
});

test('过期条目在下次判定时被清掉，文档不会无限增长', () => {
  const quota: TrackingQuota = {
    ...empty(),
    leases: { stale: { until: NOW - 1 }, fresh: { until: NOW + 1000 } },
    members: { old: { from: NOW - LIMITS.memberWindowMs, count: 9 }, 'buyer-1': { from: NOW, count: 1 } },
  };
  const result = admitTrackingQuery({ quota, ticket: 'parcel-9', member: 'buyer-1', now: NOW });
  assert.equal(result.admitted, true);
  if (!admitted(result)) return;
  assert.deepEqual(Object.keys(result.quota.leases).sort(), ['fresh', 'parcel-9']);
  assert.deepEqual(Object.keys(result.quota.members), ['buyer-1']);
});

// 复审复现：容量到顶时原来会淘汰「最接近到期」的条目，包括仍有效的租约与成员窗口，
// 于是同票冷却和成员限额都被绕过（61 个成员各查一票后，第一票又能再出站一次）。
test('租约容量到顶后拒绝新的，仍有效的租约一条都不淘汰', () => {
  const now = NOW;
  const quota = empty();
  // 构造 maxLeases 条刚放行的租约：冷却都还没到期，容量却已到顶
  for (let index = 0; index < LIMITS.maxLeases; index += 1) {
    quota.leases[`parcel-${index}`] = { until: now + 60_000 };
  }
  const blocked = rejectOf(admitTrackingQuery({ quota, ticket: 'parcel-extra', member: 'buyer-1', now }));
  assert.deepEqual(blocked, { admitted: false, reason: 'CAPACITY' });
  // 容量被拒时调用方不写库，所以传入的额度原样保留：第一票仍在冷却里
  assert.equal(Object.keys(quota.leases).length, LIMITS.maxLeases);
  assert.ok(quota.leases['parcel-0'], '仍有效的租约不得被淘汰');
});

test('成员窗口容量到顶后只拒绝新成员，已打满的窗口继续生效', () => {
  const quota = empty();
  for (let index = 0; index < LIMITS.maxMembers; index += 1) {
    quota.members[`member-${index}`] = { from: NOW - 1000, count: LIMITS.memberWindowCount };
  }
  assert.deepEqual(rejectOf(admitTrackingQuery({ quota, ticket: 'new-ticket', member: 'new-member', now: NOW })), {
    admitted: false, reason: 'CAPACITY',
  });
  // 已经在文档里的成员：窗口仍然挡住，不会因为新成员挤不进来而放行
  assert.equal(admitTrackingQuery({ quota, ticket: 'new-ticket', member: 'member-0', now: NOW }).admitted, false);
});

test('供应商总额度可配置，到顶后拒绝；跨日与跨月各自归零', () => {
  const custom = limits({ providerDailyLimit: 2, providerMonthlyLimit: 3 });
  let quota = empty();
  for (let index = 0; index < 2; index += 1) {
    const result = admitTrackingQuery({ quota, ticket: `parcel-${index}`, member: 'buyer-1', now: NOW, limits: custom });
    assert.equal(result.admitted, true);
    if (!admitted(result)) return;
    quota = result.quota;
  }
  // 日额度到顶：换票、换人都一样拒绝，且不写状态
  assert.deepEqual(rejectOf(admitTrackingQuery({ quota, ticket: 'parcel-9', member: 'buyer-2', now: NOW, limits: custom })), {
    admitted: false, reason: 'PROVIDER_QUOTA',
  });
  // 跨天：当天计数归零，但月计数继续累计
  const nextDay = Date.parse('2026-11-25T00:00:01.000Z');
  const next = admitTrackingQuery({ quota, ticket: 'parcel-10', member: 'buyer-1', now: nextDay, limits: custom });
  assert.equal(next.admitted, true);
  if (!admitted(next)) return;
  assert.deepEqual(next.quota.provider, { day: '2026-11-25', dayCount: 1, month: '2026-11', monthCount: 3 });
  // 月额度到顶：即使新的一天也拒绝
  assert.deepEqual(rejectOf(admitTrackingQuery({ quota: next.quota, ticket: 'parcel-11', member: 'buyer-2', now: nextDay, limits: custom })), {
    admitted: false, reason: 'PROVIDER_QUOTA',
  });
  // 跨月归零
  const nextMonth = Date.parse('2026-12-01T00:00:01.000Z');
  const fresh = admitTrackingQuery({ quota: next.quota, ticket: 'parcel-12', member: 'buyer-3', now: nextMonth, limits: custom });
  assert.equal(fresh.admitted, true);
  if (!admitted(fresh)) return;
  assert.deepEqual(fresh.quota.provider, { day: '2026-12-01', dayCount: 1, month: '2026-12', monthCount: 1 });
});

test('供应商额度未配置时只计数不设限，配置从环境变量读', () => {
  assert.deepEqual(readLimits(undefined), LIMITS);
  assert.equal(readLimits(undefined).providerDailyLimit, 0);
  const configured = readLimits({ SENCHE_TRACKING_PROVIDER_DAILY_LIMIT: '120', SENCHE_TRACKING_PROVIDER_MONTHLY_LIMIT: '3000' });
  assert.equal(configured.providerDailyLimit, 120);
  assert.equal(configured.providerMonthlyLimit, 3000);
  // 坏值不放大额度：非正整数一律回到「不设限」以外的保守默认（0 = 仅计数）
  assert.equal(readLimits({ SENCHE_TRACKING_PROVIDER_DAILY_LIMIT: 'abc' }).providerDailyLimit, 0);
  let quota = empty();
  const result = admitTrackingQuery({ quota, ticket: 'parcel-1', member: 'buyer-1', now: NOW });
  assert.equal(result.admitted, true);
  if (!admitted(result)) return;
  quota = result.quota;
  assert.equal(quota.provider.dayCount, 1);
});

test('独立额度文档：同票并发只有一个放行，另一个拿到冷却', async () => {
  const store = createMemoryQuotaStore();
  const [first, second] = await Promise.all([
    reserve(store, 'parcel-1', 'buyer-1', NOW),
    reserve(store, 'parcel-1', 'buyer-1', NOW),
  ]);
  assert.equal([first, second].filter((result) => result.admitted).length, 1);
  const blocked = first.admitted ? second : first;
  assert.equal(!blocked.admitted && blocked.reason, 'RATE_LIMITED');
  assert.equal(store.snapshot().revision, 1, '只落一次额度');
});

test('CAS 冲突后重读重判：另一个实例先写了成员窗口，本实例仍按最新状态判定', async () => {
  const store = createMemoryQuotaStore();
  // 另一个写入方在 read 与 commit 之间推进了文档：commit 返回 false，reserveQuota 重读重判
  const originalRead = store.read;
  let raced = false;
  store.read = async () => {
    const snapshot = await originalRead();
    if (!raced) {
      raced = true;
      store.write({ ...empty(), members: { 'buyer-1': { from: NOW, count: LIMITS.memberWindowCount } } });
    }
    return snapshot;
  };
  const result = await reserve(store, 'parcel-9', 'buyer-1', NOW);
  assert.equal(!result.admitted && result.reason, 'RATE_LIMITED', '重读后应看到别处写进去的成员窗口');
});

test('存储读或写抛错、快照坏形状、CAS 一直失败都不放行', async () => {
  const readFailure = createMemoryQuotaStore();
  readFailure.read = async () => { throw new Error('collection unavailable'); };
  assert.deepEqual(await reserve(readFailure, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });

  const commitFailure = createMemoryQuotaStore();
  commitFailure.commit = async () => { throw new Error('write conflict'); };
  assert.deepEqual(await reserve(commitFailure, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });
  assert.equal(Object.keys(commitFailure.snapshot().quota.leases).length, 0);

  const broken = createMemoryQuotaStore();
  broken.read = async () => ({ revision: 'nope', quota: null }) as unknown as QuotaRecord;
  assert.deepEqual(await reserve(broken, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });

  const busy = createMemoryQuotaStore();
  busy.commit = async () => false;
  assert.deepEqual(await reserve(busy, 'parcel-1', 'buyer-1', NOW), { admitted: false, reason: 'UNAVAILABLE' });
  assert.deepEqual(await reserveQuota({ store: null, ticket: 't', member: 'm', now: NOW }), { admitted: false, reason: 'UNAVAILABLE' });
});

test('额度文档字节超限时拒绝出站，不写坏文档', async () => {
  const store = createMemoryQuotaStore();
  const result = await reserve(store, 'parcel-1', 'buyer-1', NOW, { maxQuotaBytes: 64 });
  assert.deepEqual(result, { admitted: false, reason: 'CAPACITY' });
  assert.equal(store.snapshot().revision, 0, '被拒绝的放行不得写额度文档');
});

test('供应商额度在独立文档里原子累计', async () => {
  const store = createMemoryQuotaStore();
  assert.equal((await reserve(store, 'parcel-1', 'buyer-1', NOW, { providerDailyLimit: 2 })).admitted, true);
  assert.equal((await reserve(store, 'parcel-2', 'buyer-2', NOW, { providerDailyLimit: 2 })).admitted, true);
  assert.deepEqual(await reserve(store, 'parcel-3', 'buyer-3', NOW, { providerDailyLimit: 2 }), {
    admitted: false, reason: 'PROVIDER_QUOTA',
  });
  const usage = store.snapshot().quota.provider;
  assert.equal(usage.dayCount, 2);
  assert.equal(usage.monthCount, 2);
  assert.equal(store.snapshot().revision, 2, '被供应商额度挡下的那次不写文档');
});

function rejectOf(result: AdmitResult) {
  return result.admitted ? null : result;
}
