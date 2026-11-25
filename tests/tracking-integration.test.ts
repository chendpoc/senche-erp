const { admitFixtureMembers }: { admitFixtureMembers(payload: string): string } = require('../scripts/demo/phone-fixture.cts');
/**
 * 物流查询接线的离线回归（CDPF-26 接线批次修订）。
 *
 * 走真实 handler、真实适配层与真实额度判定，只把「出站传输」和「额度文档」换成注入的替身：
 * 传输是本地假供应商，额度文档是内存 CAS 替身（与集合实现同一契约）。
 * 因此验的是接线本身：鉴权与可见范围、零出站、独立额度文档、供应商总额度、容量失败关闭、
 * 回包前的权限与运单复核，以及仓库文档不被查询写入。
 * 全程合成数据、零真实出站；未验项见 docs/logistics-tracking-adapter.md。
 */
import type {
  Diagnostics, MemoryQuotaStore, OutboundRequest, OutboundResponse, TrackingFacade,
} from '../cloudfunctions/sencheWarehouse/tracking/types.ts';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const tracking: TrackingFacade = require('../cloudfunctions/sencheWarehouse/tracking/index.ts');
const handlerModule = require('../cloudfunctions/sencheWarehouse/handler.js') as {
  createHandler: (options: Record<string, unknown>) => (event: unknown, context: unknown) => Promise<unknown>;
  APP_ID: string;
};

const { createHandler, APP_ID } = handlerModule;
const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const other = 'openid-buyer2-000000000000000';
const memberKey = (openId: string) => createHash('sha256').update(openId).digest('hex');

const ENV = {
  SENCHE_TRACKING_ENABLED: '1',
  SENCHE_TRACKING_PROVIDER: 'kuaidi100',
  SENCHE_TRACKING_KUAIDI100_CUSTOMER: 'test-customer',
  SENCHE_TRACKING_KUAIDI100_KEY: 'test-key',
  SENCHE_TRACKING_TIMEOUT_MS: '500',
};

// 合成回包：圆通不需要面单核验，所以接线的成功路径能真的出站一次（注入的假供应商）
const DELIVERED = {
  message: 'ok',
  state: '3',
  status: '200',
  condition: 'F00',
  ischeck: '1',
  com: 'yuantong',
  nu: 'YT0000000000000',
  data: [
    { time: '2026-11-20 09:12:05', ftime: '2026-11-20 09:12:05', context: '快件已签收，签收人：本人。运单 YT0000000000000，电话13800001234' },
    { time: '2026-11-20 07:30:00', ftime: '2026-11-20 07:30:00', context: '快件正在派送途中' },
  ],
};

type Seed = {
  ownerId?: string;
  carrier?: string;
  tickets?: string[];
  status?: string;
  deleted?: boolean;
  /** 旧记录形状：包裹行有运单号，样品自己的副本丢了，查详情时没有可查询的单号。 */
  numberless?: boolean;
};

// 只构造物流查询要用到的最小仓库文档：样品、包裹与成员映射，其余按 validateState 的形状留空
function seedPayload({ ownerId = 'buyer-1', carrier = '圆通速递', tickets = ['YT0000000000000'], status = 'transit', deleted = false, numberless = false }: Seed = {}) {
  const samples = tickets.map((trackingNo, index) => ({
    id: `sample-${index + 1}`, code: `SY-${101 + index}`, typeId: `type-${101 + index}`,
    submitterId: ownerId, ownerId, status, settled: false, deleted,
    createdAt: '2026-11-20 10:00:00', shippedAt: '2026-11-20 11:00:00', receipt: null,
    quantity: 2, category: ['家居生活', '杯壶器皿'], updatedAt: '2026-11-20 11:00:00',
    carrier, trackingNo: numberless ? '' : trackingNo, parcelId: `parcel-${101 + index}`,
  }));
  return {
    members: { [memberKey(admin)]: 'admin', [memberKey(buyer)]: 'buyer-1', [memberKey(other)]: 'buyer-2' },
    createRequests: {},
    state: {
      version: 1.4, sequence: 100 + tickets.length, logSequence: 0, userId: 'admin',
      users: [
        { id: 'admin', name: '仓库管理员', role: 'admin', department: '样品间', active: true },
        { id: 'buyer-1', name: '林悦', role: 'buyer', department: '家居生活组', active: true },
        { id: 'buyer-2', name: '陈嘉', role: 'buyer', department: '食品选品组', active: true },
      ],
      shelves: [{ id: 'shelf-a', name: 'A-01', area: '样品间', code: 'SHELF-A-01' }],
      samples,
      types: samples.map((sample) => ({
        id: sample.typeId, code: `YP-202611-${sample.code}`, name: '测试杯', spec: '350 mL',
        category: ['家居生活', '杯壶器皿'], ownerId, visibility: 'public', archived: false, nextUnit: 0,
      })),
      // 包裹行始终有运单号（validateState 要求），样品副本可能缺失，两者分开构造
      parcels: tickets.map((trackingNo, index) => ({ id: `parcel-${101 + index}`, carrier, trackingNo })),
      receipts: [], units: [], exceptions: [], logs: [], commands: {},
    },
  };
}

function harness({ env = ENV, http, seed, omit, quota }: {
  env?: Record<string, string>;
  http?: (request: OutboundRequest) => OutboundResponse | Promise<OutboundResponse>;
  seed?: Record<string, unknown>;
  omit?: 'tracking' | 'http' | 'quotaStore';
  quota?: MemoryQuotaStore;
} = {}) {
  let doc: { revision: number; payload?: string } = { revision: 1, payload: admitFixtureMembers(JSON.stringify(seed || seedPayload())) };
  const calls: OutboundRequest[] = [];
  const reports: { stage: string; fields: Diagnostics }[] = [];
  const respond = http || (() => ({ status: 200, body: JSON.stringify(DELIVERED) }));
  // 额度文档是另一份文档：查询只写它，不碰仓库文档
  const quotaStore = quota || tracking.createMemoryQuotaStore();
  const handler = createHandler({
    env,
    tracking: omit === 'tracking' ? null : tracking,
    http: omit === 'http' ? null : (request: OutboundRequest) => {
      calls.push(request);
      return respond(request);
    },
    quotaStore: omit === 'quotaStore' ? null : quotaStore,
    read: async () => structuredClone(doc),
    commit: async (revision: number, payload: string) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
    upload: async () => '',
    download: async () => null,
    temporaryUrls: async (list: string[]) => list.map(() => ''),
    report: (stage: string, fields: Diagnostics) => { reports.push({ stage, fields }); },
    target: () => ({ functionName: 'sencheWarehouse', envId: 'isolated-test-env', collection: 'c', document: 'main' }),
  });
  const call = async (openId: string, args: unknown[], appId = APP_ID) =>
    await handler({ action: 'queryTracking', args }, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' }) as Result;
  const quotaOf = () => quotaStore.snapshot().quota;
  const quotaRevision = () => quotaStore.snapshot().revision;
  const revision = () => doc.revision;
  // 测试里模拟「另一次写入」：只暴露用例真正会改的字段，避免整份 payload 走 any
  const mutate = (fn: (payload: MutablePayload) => void) => {
    const payload = JSON.parse(String(doc.payload)) as MutablePayload;
    fn(payload);
    doc = { revision: doc.revision + 1, payload: JSON.stringify(payload) };
  };
  return { call, calls, reports, quota: quotaOf, quotaRevision, quotaStore, revision, mutate, doc: () => doc };
}

type Result = { ok: boolean; code?: string; message?: string; retryAfterSeconds?: number; data?: Record<string, unknown> };
type MutablePayload = {
  people: { phones: Record<string, string>; phoneAllowlist: Record<string, { active: boolean }> };
  state: {
    users: { id: string; active: boolean }[];
    samples: { handoverPending?: boolean; trackingNo: string }[];
    parcels: { trackingNo: string }[];
  };
};

const parity = (result: Result, code: string) => {
  assert.equal(result.ok, false, `应拒绝，实际返回 ${JSON.stringify(result)}`);
  assert.equal(result.code, code);
  assert.ok(result.message, '拒绝必须带固定文案');
};

const deferred = () => {
  let release: (value: OutboundResponse) => void = () => {};
  const promise = new Promise<OutboundResponse>((resolve) => { release = resolve; });
  return { promise, resolve: release };
};
const until = async (ready: () => boolean) => {
  for (let index = 0; index < 200 && !ready(); index += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.ok(ready(), '等待条件未在预期时间内成立');
};

test('未授权身份在前置拒绝，且零出站零写入', async () => {
  const h = harness();
  const before = h.revision();
  parity(await h.call(buyer, ['sample-1'], 'wx-not-our-app'), 'IDENTITY');
  // 没加入仓库的微信：连成员都算不上
  parity(await h.call('openid-stranger-000000000000', ['sample-1']), 'PHONE_REQUIRED');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before);
  assert.equal(h.quotaRevision(), 0, '前置拒绝不得占额度');
});

test('非寄样人查不到这一票，管理员可以；被拒绝的一方零出站', async () => {
  const h = harness();
  const before = h.revision();
  parity(await h.call(other, ['sample-1']), 'REJECTED');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before);

  const allowed = await h.call(admin, ['sample-1']);
  assert.equal(allowed.ok, true);
  assert.equal(h.calls.length, 1);
});

test('归档样品与非样品编号都在出站前挡住', async () => {
  const h = harness({ seed: seedPayload({ deleted: true }) });
  const before = h.revision();
  parity(await h.call(buyer, ['sample-1']), 'REJECTED');
  parity(await h.call(buyer, ['not a sample id']), 'ACTION');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before);
});

test('缺运单号、未配置、没装入适配层与没有额度存储都在出站前拒绝，不占额度', async () => {
  const numberless = harness({ seed: seedPayload({ numberless: true }) });
  parity(await numberless.call(buyer, ['sample-1']), 'NO_TRACKING');
  // 环境变量未被负责人开通：不给凭据就按「服务未开通」，绝不猜默认值
  const unconfigured = harness({ env: {} });
  parity(await unconfigured.call(buyer, ['sample-1']), 'PROVIDER_NOT_CONFIGURED');
  // 部署包里没有装入编译后的适配层，或者没有注入出站传输：可选能力缺位不得影响其余仓库操作
  const noModule = harness({ omit: 'tracking' });
  parity(await noModule.call(buyer, ['sample-1']), 'PROVIDER_NOT_CONFIGURED');
  const noTransport = harness({ omit: 'http' });
  parity(await noTransport.call(buyer, ['sample-1']), 'PROVIDER_NOT_CONFIGURED');
  // 额度集合尚未开通时不注入额度存储：宁可报未开通，也不在没有额度保护时出站
  const noQuota = harness({ omit: 'quotaStore' });
  parity(await noQuota.call(buyer, ['sample-1']), 'PROVIDER_NOT_CONFIGURED');

  for (const run of [numberless, unconfigured, noModule, noTransport, noQuota]) {
    assert.equal(run.calls.length, 0);
    assert.equal(run.revision(), 1, '前置拒绝不得写仓库文档');
    assert.equal(run.quotaRevision(), 0, '前置拒绝不得占额度');
  }
});

test('运单要求面单核验但页面没有采集渠道时，前置拒绝且零出站', async () => {
  const h = harness({ seed: seedPayload({ carrier: '顺丰速运', tickets: ['SF0000000000000'] }) });
  const before = h.revision();
  parity(await h.call(buyer, ['sample-1']), 'VERIFICATION_REQUIRED');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before, '前置拒绝不该写库');
  assert.equal(h.quotaRevision(), 0, '前置拒绝不该占额度');
});

test('成功查询带回来源、状态、查询时间与轨迹，额度只写独立文档', async () => {
  const h = harness();
  const before = h.revision();
  const result = await h.call(buyer, ['sample-1']);
  assert.equal(result.ok, true);
  const data = result.data || {};
  assert.equal(data.outcome, 'FOUND');
  assert.equal(data.source, 'provider');
  assert.equal(data.status, 'delivered');
  assert.equal(data.statusLabel, '已签收');
  assert.ok(typeof data.queriedAt === 'string' && data.queriedAt.endsWith('Z'), '查询时间是带时区的 ISO 时间');
  assert.equal(data.lastEventAt, '2026-11-20T09:12:05+08:00');
  const events = data.events as { occurredAt: string; description: string }[];
  assert.equal(events.length, 2);
  // 回包不泄露完整运单号与手机号
  assert.ok(!JSON.stringify(data).includes('YT0000000000000'), '回包不得包含完整运单号');
  assert.ok(!JSON.stringify(data).includes('13800001234'), '轨迹文本必须脱敏');
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].body.includes('YT0000000000000'), '出站请求带的是真实运单号');
  // 限流状态在独立的额度文档里：仓库文档既不涨 revision，也不出现 trackingQuota
  assert.equal(h.revision(), before, '查询不得写仓库文档，否则会与仓储写入抢 CAS');
  assert.equal(JSON.parse(String(h.doc().payload)).trackingQuota, undefined);
  assert.equal(h.quotaRevision(), 1);
  const quota = h.quota();
  assert.deepEqual(Object.keys(quota.leases), ['parcel-101']);
  assert.deepEqual(quota.members['buyer-1'], { from: quota.members['buyer-1'].from, count: 1 });
  assert.equal(quota.provider.dayCount, 1);
  // 诊断走脱敏字段：单号只以掩码形式进日志
  const diagnostic = h.reports.find((entry) => entry.stage === 'tracking_query');
  assert.ok(diagnostic);
  assert.ok(!JSON.stringify(diagnostic).includes('YT0000000000000'));
});

test('同票并发：两个实例只有一个出站，另一个拿到限流与剩余秒数', async () => {
  const h = harness();
  const [first, second] = await Promise.all([h.call(buyer, ['sample-1']), h.call(admin, ['sample-1'])]);
  assert.equal([first, second].filter((result) => result.ok).length, 1, '同一票只能有一次成功查询');
  const blocked = first.ok ? second : first;
  assert.equal(blocked.code, 'RATE_LIMITED');
  assert.ok(Number(blocked.retryAfterSeconds) > 0, '限流回包要告诉页面还要等多久');
  assert.equal(h.calls.length, 1, '并发时第二个请求不得出站');
  assert.equal(h.quotaRevision(), 1, '只落一次租约');
  assert.equal(h.revision(), 1, '并发查询也不碰仓库文档');
});

test('冷却期内重复点击零出站，冷却到期后可再查', async () => {
  const h = harness();
  assert.equal((await h.call(buyer, ['sample-1'])).ok, true);
  const dismissed = await h.call(buyer, ['sample-1']);
  assert.equal(dismissed.code, 'RATE_LIMITED');
  assert.equal(h.calls.length, 1);

  // 把租约推到已过期，等价于等满 30 分钟；不靠改动实现里的时钟
  const quota = h.quota();
  quota.leases['parcel-101'].until = Date.now() - 1;
  h.quotaStore.write(quota);
  const retried = await h.call(buyer, ['sample-1']);
  assert.equal(retried.ok, true);
  assert.equal(h.calls.length, 2);
});

test('上游失败按固定业务码返回并保留租约，避免拿计费接口反复重试', async () => {
  const h = harness({ http: () => ({ status: 502, body: 'upstream exploded' }) });
  const result = await h.call(buyer, ['sample-1']);
  parity(result, 'UPSTREAM_ERROR');
  assert.match(String(result.message), /物流服务暂时不可用/);
  assert.ok(!String(result.message).includes('exploded'), '上游原文不进回包');

  const retried = await h.call(buyer, ['sample-1']);
  assert.equal(retried.code, 'RATE_LIMITED', '失败的那次已经出站，冷却仍然生效');
  assert.equal(h.calls.length, 1);
});

test('超时归为 UPSTREAM_TIMEOUT，非法 JSON 与无效轨迹都不伪装成无轨迹', async () => {
  const timedOut = harness({ http: () => { throw Object.assign(new Error('socket hang up'), { name: 'AbortError' }); } });
  parity(await timedOut.call(buyer, ['sample-1']), 'UPSTREAM_TIMEOUT');

  const broken = harness({ http: () => ({ status: 200, body: '<html>not json</html>' }) });
  parity(await broken.call(buyer, ['sample-1']), 'UPSTREAM_ERROR');

  const invalidTrace = harness({
    http: () => ({ status: 200, body: JSON.stringify({ state: '3', data: [{ ftime: '2026-02-30 10:00:00', context: '不存在的日期' }] }) }),
  });
  parity(await invalidTrace.call(buyer, ['sample-1']), 'UPSTREAM_ERROR');

  // 供应商明确无轨迹是真结果，不是错误；页面显示「状态待确认」而不是签收
  const noTrace = harness({ http: () => ({ status: 200, body: JSON.stringify({ result: false, returnCode: '500', message: '查询无结果' }) }) });
  const empty = await noTrace.call(buyer, ['sample-1']);
  assert.equal(empty.ok, true);
  assert.equal((empty.data || {}).outcome, 'NO_TRACE');
  assert.equal((empty.data || {}).statusLabel, '状态待确认');
});

test('成员窗口打满后限流，同票租约之外还有一层总量控制', async () => {
  const limit = tracking.LIMITS.memberWindowCount;
  const tickets = Array.from({ length: limit + 1 }, (_value, index) => `YT00000000000${String(index).padStart(2, '0')}`);
  const h = harness({ seed: seedPayload({ tickets }) });
  for (let index = 0; index < limit; index += 1) {
    const result = await h.call(buyer, [`sample-${index + 1}`]);
    assert.equal(result.ok, true, `第 ${index + 1} 票应放行`);
  }
  const blocked = await h.call(buyer, [`sample-${limit + 1}`]);
  assert.equal(blocked.code, 'RATE_LIMITED');
  assert.equal(h.calls.length, limit, '被限额挡住的那次不得出站');
});

// 复审复现 1：容量到顶原来会淘汰仍有效的租约与成员窗口，于是同票冷却与成员限额都被绕过。
test('额度容量到顶时拒绝出站，仍有效的租约不被淘汰', async () => {
  const quota = tracking.createMemoryQuotaStore();
  const seeded = tracking.readTrackingQuota(undefined);
  for (let index = 0; index < tracking.LIMITS.maxLeases; index += 1) {
    // 用不与样品包裹重名的票标识，确保被拒的原因是容量而不是同票冷却
    seeded.leases[`busy-ticket-${index}`] = { until: Date.now() + 60 * 60 * 1000 };
  }
  quota.write(seeded);
  const h = harness({ quota });
  const before = h.quotaRevision();
  const result = await h.call(buyer, ['sample-1']);
  parity(result, 'CAPACITY');
  assert.equal(h.calls.length, 0, '容量不足时不得出站');
  assert.equal(h.quotaRevision(), before, '容量不足时不得改写额度文档');
  assert.ok(h.quota().leases['parcel-101'] === undefined);
  assert.ok(h.quota().leases['busy-ticket-0'], '仍有效的租约必须保留');
  assert.equal(h.revision(), 1);
});

// 复审复现的另一半：容量到顶时仍有效的同票租约继续挡住重复查询（原实现会把它淘汰再放行一次）
test('额度容量到顶时，仍在冷却的同票依旧返回限流而不是重新出站', async () => {
  const quota = tracking.createMemoryQuotaStore();
  const seeded = tracking.readTrackingQuota(undefined);
  seeded.leases['parcel-101'] = { until: Date.now() + 30 * 60 * 1000 };
  for (let index = 0; index < tracking.LIMITS.maxLeases - 1; index += 1) {
    seeded.leases[`busy-ticket-${index}`] = { until: Date.now() + 60 * 60 * 1000 };
  }
  quota.write(seeded);
  const h = harness({ quota });
  const result = await h.call(buyer, ['sample-1']);
  parity(result, 'RATE_LIMITED');
  assert.ok(Number(result.retryAfterSeconds) > 0);
  assert.equal(h.calls.length, 0);
});

test('额度文档损坏时在出站前拒绝，且不覆盖坏记录', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const empty = tracking.readTrackingQuota(undefined);
  for (const damaged of [
    { ...empty, leases: { 'parcel-101': { until: String(Date.now() + 30 * 60 * 1000) } } },
    { ...empty, members: { 'buyer-1': { from: Date.now(), count: '10' } } },
    { ...empty, provider: { day, dayCount: '1', month: day.slice(0, 7), monthCount: 1 } },
    null,
  ]) {
    const store = tracking.createMemoryQuotaStore(damaged, { revision: 7 });
    const fixture = harness({ env: { ...ENV, SENCHE_TRACKING_PROVIDER_DAILY_LIMIT: '1' }, quota: store });
    const warehouseBefore = fixture.doc();
    let writes = 0;
    const commit = store.commit;
    store.commit = (...args) => { writes += 1; return commit(...args); };
    parity(await fixture.call(buyer, ['sample-1']), 'LIMITER_UNAVAILABLE');
    assert.equal(fixture.calls.length, 0);
    assert.equal(writes, 0);
    assert.deepEqual(await store.read(), { revision: 7, quota: damaged });
    assert.deepEqual(fixture.doc(), warehouseBefore);
  }
});

test('额度存储读写异常时拒绝出站，不写仓库文档', async () => {
  const h = harness();
  h.quotaStore.read = async () => { throw new Error('collection unavailable'); };
  const before = h.quotaRevision();
  parity(await h.call(buyer, ['sample-1']), 'LIMITER_UNAVAILABLE');
  assert.equal(h.calls.length, 0, '存储异常时不得出站');
  assert.equal(h.quotaRevision(), before);
  assert.equal(h.revision(), 1);

  const commitFails = harness();
  commitFails.quotaStore.commit = async () => { throw new Error('write conflict'); };
  parity(await commitFails.call(buyer, ['sample-1']), 'LIMITER_UNAVAILABLE');
  assert.equal(commitFails.calls.length, 0);
});

test('供应商日总额度可配置且原子执行：到顶后换票换人都拒绝出站', async () => {
  const h = harness({
    env: { ...ENV, SENCHE_TRACKING_PROVIDER_DAILY_LIMIT: '1' },
    seed: seedPayload({ tickets: ['YT0000000000001', 'YT0000000000002'] }),
  });
  assert.equal((await h.call(buyer, ['sample-1'])).ok, true);
  const blocked = await h.call(admin, ['sample-2']);
  parity(blocked, 'PROVIDER_QUOTA');
  assert.equal(h.calls.length, 1, '额度到顶后不得再出站');
  assert.equal(h.quota().provider.dayCount, 1);
});

// 复审复现 2：出站期间成员被停用、包裹被交接或换票，原来仍会把旧回包返回给调用方。
test('出站期间成员被停用：丢弃回包并返回 MEMBERSHIP，已用额度保留', async () => {
  const provider = deferred();
  const h = harness({ http: () => provider.promise });
  const pending = h.call(buyer, ['sample-1']);
  await until(() => h.calls.length === 1);
  h.mutate((payload) => { payload.state.users.find((user) => user.id === 'buyer-1')!.active = false; });
  provider.resolve({ status: 200, body: JSON.stringify(DELIVERED) });
  const result = await pending;
  parity(result, 'MEMBERSHIP');
  assert.equal(h.calls.length, 1);
  // 额度不退：那次已经出站，可能已计费；退额度等于给被撤权账号免费重试
  assert.deepEqual(Object.keys(h.quota().leases), ['parcel-101']);
});

test('出站期间撤销手机号准入时丢弃运单回包', async () => {
  const provider = deferred();
  const h = harness({ http: () => provider.promise });
  const pending = h.call(buyer, ['sample-1']);
  await until(() => h.calls.length === 1);
  h.mutate(({ people }) => { people.phoneAllowlist[people.phones['buyer-1']].active = false; });
  provider.resolve({ status: 200, body: JSON.stringify(DELIVERED) });
  parity(await pending, 'PHONE_NOT_ALLOWED');
  assert.deepEqual(Object.keys(h.quota().leases), ['parcel-101']);
});

test('出站期间包裹被交接：丢弃回包，已用额度保留', async () => {
  const provider = deferred();
  const h = harness({ http: () => provider.promise });
  const pending = h.call(buyer, ['sample-1']);
  await until(() => h.calls.length === 1);
  h.mutate((payload) => { payload.state.samples[0].handoverPending = true; });
  provider.resolve({ status: 200, body: JSON.stringify(DELIVERED) });
  parity(await pending, 'REJECTED');
  assert.deepEqual(Object.keys(h.quota().leases), ['parcel-101']);
});

test('出站期间运单被换掉：丢弃旧票回包', async () => {
  const provider = deferred();
  const h = harness({ http: () => provider.promise });
  const pending = h.call(buyer, ['sample-1']);
  await until(() => h.calls.length === 1);
  h.mutate((payload) => {
    payload.state.samples[0].trackingNo = 'YT9999999999999';
    payload.state.parcels[0].trackingNo = 'YT9999999999999';
  });
  provider.resolve({ status: 200, body: JSON.stringify(DELIVERED) });
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.code, 'REJECTED', '换票后的旧回包不得落到当前运单上');
  // 旧票的租约仍在，页面对旧票重试会被冷却挡住
  assert.deepEqual(Object.keys(h.quota().leases), ['parcel-101']);
});

test('出站期间被撤权时，连失败回包也要按最新权限丢弃', async () => {
  const provider = deferred();
  const h = harness({ http: () => provider.promise });
  const pending = h.call(buyer, ['sample-1']);
  await until(() => h.calls.length === 1);
  h.mutate((payload) => { payload.state.samples[0].handoverPending = true; });
  provider.resolve({ status: 502, body: 'upstream exploded' });
  parity(await pending, 'REJECTED');
  assert.equal(h.calls.length, 1);
});
