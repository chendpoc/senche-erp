/**
 * 物流查询接线的离线回归（CDPF-26 接线批次）。
 *
 * 走真实 handler、真实适配层，只把出站传输换成注入的假供应商，因此验的是接线本身：
 * 鉴权与可见范围、零出站、同票租约与并发、重试与失败归类、回包脱敏。
 * 全程合成数据、零真实出站；未验项见 docs/logistics-tracking-adapter.md。
 */
import type {
  Diagnostics, OutboundRequest, OutboundResponse, TrackingFacade,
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

function harness({ env = ENV, http, seed, omit }: { env?: Record<string, string>; http?: (request: OutboundRequest) => OutboundResponse | Promise<OutboundResponse>; seed?: Record<string, unknown>; omit?: 'tracking' | 'http' } = {}) {
  let doc: { revision: number; payload?: string } = { revision: 1, payload: JSON.stringify(seed || seedPayload()) };
  const calls: OutboundRequest[] = [];
  const reports: { stage: string; fields: Diagnostics }[] = [];
  const respond = http || (() => ({ status: 200, body: JSON.stringify(DELIVERED) }));
  const handler = createHandler({
    env,
    tracking: omit === 'tracking' ? null : tracking,
    http: omit === 'http' ? null : (request: OutboundRequest) => {
      calls.push(request);
      return respond(request);
    },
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
  const quota = () => JSON.parse(doc.payload || '{}').trackingQuota;
  const revision = () => doc.revision;
  return { call, calls, reports, quota, revision, doc: () => doc };
}

type Result = { ok: boolean; code?: string; message?: string; retryAfterSeconds?: number; data?: Record<string, unknown> };

const parity = (result: Result, code: string) => {
  assert.equal(result.ok, false, `应拒绝，实际返回 ${JSON.stringify(result)}`);
  assert.equal(result.code, code);
  assert.ok(result.message, '拒绝必须带固定文案');
};

test('未授权身份在前置拒绝，且零出站零写入', async () => {
  const h = harness();
  const before = h.revision();
  parity(await h.call(buyer, ['sample-1'], 'wx-not-our-app'), 'IDENTITY');
  // 没加入仓库的微信：连成员都算不上
  parity(await h.call('openid-stranger-000000000000', ['sample-1']), 'MEMBERSHIP');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before);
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

test('缺运单号、未配置与没装入适配层都在出站前拒绝，不写库也不占额度', async () => {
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

  for (const run of [numberless, unconfigured, noModule, noTransport]) {
    assert.equal(run.calls.length, 0);
    assert.equal(run.revision(), 1, '前置拒绝不得写库');
    assert.equal(run.quota(), undefined, '前置拒绝不得占额度');
  }
});

test('运单要求面单核验但页面没有采集渠道时，前置拒绝且零出站', async () => {
  const h = harness({ seed: seedPayload({ carrier: '顺丰速运', tickets: ['SF0000000000000'] }) });
  const before = h.revision();
  parity(await h.call(buyer, ['sample-1']), 'VERIFICATION_REQUIRED');
  assert.equal(h.calls.length, 0);
  assert.equal(h.revision(), before, '前置拒绝不该写库');
});

test('成功查询带回来源、状态、查询时间与轨迹，并落下同票租约', async () => {
  const h = harness();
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
  const quota = h.quota();
  assert.deepEqual(Object.keys(quota.leases), ['parcel-101']);
  assert.deepEqual(quota.members['buyer-1'], { from: quota.members['buyer-1'].from, count: 1 });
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
  assert.equal(h.revision(), 2, '只落一次租约');
});

test('冷却期内重复点击零出站，冷却到期后可再查', async () => {
  const h = harness();
  assert.equal((await h.call(buyer, ['sample-1'])).ok, true);
  const dismissed = await h.call(buyer, ['sample-1']);
  assert.equal(dismissed.code, 'RATE_LIMITED');
  assert.equal(h.calls.length, 1);

  // 把租约推到已过期，等价于等满 30 分钟；不靠改动实现里的时钟
  const payload = JSON.parse(String(h.doc().payload));
  payload.trackingQuota.leases['parcel-101'].until = Date.now() - 1;
  h.doc().payload = JSON.stringify(payload);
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
