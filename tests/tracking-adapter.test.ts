/**
 * 物流查询适配层的离线回归（CDPF-26）。
 *
 * 全部用例只用合成夹具与注入的出站替身：不发真实物流请求、不用真实运单、不读凭据。
 * 用例直接加载 TypeScript 源码，运行环境需要 Node 的类型剥离能力（Node 24，或 22.18 以上），
 * 与 `tests/sample-qr.test.ts` 的加载方式一致。
 */
import type {
  CarriersModule, Diagnostics, EventsModule, KdniaoCredentials, KdniaoModule, Kuaidi100Credentials, Kuaidi100Module,
  OutboundRequest, OutboundResponse, StatusModule, TrackingConfig, TrackingFacade, TrackingResult, Verification,
} from '../cloudfunctions/sencheWarehouse/tracking/types.ts';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const tracking: TrackingFacade = require('../cloudfunctions/sencheWarehouse/tracking/index.ts');
const kuaidi100: Kuaidi100Module = require('../cloudfunctions/sencheWarehouse/tracking/providers/kuaidi100.ts');
const kdniao: KdniaoModule = require('../cloudfunctions/sencheWarehouse/tracking/providers/kdniao.ts');
const config: import('../cloudfunctions/sencheWarehouse/tracking/types.ts').ConfigModule =
  require('../cloudfunctions/sencheWarehouse/tracking/config.ts');
const status: StatusModule = require('../cloudfunctions/sencheWarehouse/tracking/status.ts');
const events: EventsModule = require('../cloudfunctions/sencheWarehouse/tracking/events.ts');

const fixture = (name: string): unknown => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'tracking', name), 'utf8'));

const PHONE: Verification = { phone: '13800001234' };
const SF_PARCEL = { carrier: '顺丰速运', trackingNo: 'SF0000000000000' };
const YTO_PARCEL = { carrier: '圆通速递', trackingNo: 'YT0000000000000' };
const KUAIDI100_CREDENTIALS: Kuaidi100Credentials = { customer: 'test-customer', key: 'test-key' };
const KDNIAO_CREDENTIALS: KdniaoCredentials = { eBusinessId: '1000000', appKey: 'test-app-key' };
const KUAIDI100_CONFIG: TrackingConfig = {
  provider: 'kuaidi100',
  credentials: KUAIDI100_CREDENTIALS,
  timeoutMs: 50,
};
const KDNIAO_CONFIG: TrackingConfig = {
  provider: 'kdniao',
  credentials: KDNIAO_CREDENTIALS,
  timeoutMs: 50,
};
const clock = () => new Date('2026-11-23T05:00:00.000Z');

const { toStatus } = status;
const { readTrackingConfig } = config;

type Respond = (request: OutboundRequest, callIndex: number) => OutboundResponse | Promise<OutboundResponse>;

function service(configValue: TrackingConfig | null, respond: Respond, report?: (stage: string, fields: Diagnostics) => void) {
  const calls: OutboundRequest[] = [];
  let sequence = 0;
  const query = tracking.createTrackingService({
    config: configValue,
    http: async (request: OutboundRequest) => {
      calls.push(request);
      return respond(request, calls.length);
    },
    clock,
    nextRequestId: () => 'req-' + String(++sequence).padStart(3, '0'),
    report,
  });
  return { query, calls };
}

const reply = (payload: unknown, statusCode = 200): Respond => () => ({
  status: statusCode,
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
});

function field(body: string, name: string): string {
  const match = new RegExp('(?:^|&)' + name + '=([^&]*)').exec(body);
  if (!match) throw new Error(`${name} 未出现在请求体`);
  return match[1];
}

// 同一包裹在命中、无轨迹、轨迹全无效三种回包下的请求体：请求只取决于入参，与回包无关。
async function bodiesFor(
  configValue: TrackingConfig,
  parcel: { carrier: string; trackingNo: string },
  options: { verification?: Verification },
  payloads: unknown[],
): Promise<string[]> {
  const bodies: string[] = [];
  for (const payload of payloads) {
    const { query, calls } = service(configValue, reply(payload));
    try {
      await query(parcel, options);
    } catch (error) {
      // 无效轨迹会被归为上游错误，请求体同样只取决于入参。
    }
    assert.equal(calls.length, 1);
    bodies.push(calls[0].body);
  }
  return bodies;
}

test('配置只在启用且凭据齐全时生效，超时时长限制在 1–8 秒', () => {
  const credentials = { SENCHE_TRACKING_KUAIDI100_CUSTOMER: 'c', SENCHE_TRACKING_KUAIDI100_KEY: 'k' };
  assert.equal(readTrackingConfig({}), null);
  assert.equal(readTrackingConfig({ SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100' }), null);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '0', SENCHE_TRACKING_PROVIDER: 'kuaidi100',
  }), null);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100',
  })?.timeoutMs, 3000);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: 'true', SENCHE_TRACKING_PROVIDER: 'KUAIDI100',
  })?.provider, 'kuaidi100');
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100', SENCHE_TRACKING_TIMEOUT_MS: '25000',
  })?.timeoutMs, 8000);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100', SENCHE_TRACKING_TIMEOUT_MS: '60',
  })?.timeoutMs, 1000);
  assert.equal(readTrackingConfig({
    SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kdniao', SENCHE_TRACKING_KUAIDI100_CUSTOMER: 'c',
  }), null);
});

test('表单里的承运商都能映射到两家供应商，其他快递与未登记承运商不可查', () => {
  ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS'].forEach((name) => {
    assert.ok(tracking.resolveCarrier('kuaidi100', name)?.code, name);
    assert.ok(tracking.resolveCarrier('kdniao', name)?.code, name);
  });
  assert.equal(tracking.resolveCarrier('kuaidi100', '其他快递'), null);
  assert.equal(tracking.resolveCarrier('kdniao', '其他快递'), null);
  assert.equal(tracking.resolveCarrier('kdniao', '德邦快递'), null);
  assert.equal(tracking.resolveCarrier('kuaidi100', '顺丰速运')?.verification, 'phone');
  assert.equal(tracking.resolveCarrier('kuaidi100', '圆通速递')?.verification, null);
  assert.equal(tracking.resolveCarrier('kdniao', '京东物流')?.verification, 'customer');
});

test('京东商家码只在快递鸟这一侧要求，快递100 的实时查询没有这个字段', () => {
  // 快递100 官方实时查询 param 只有 com/num/phone/from/to/resultv2/show/order/lang/needCourierInfo，
  // phone 仅对顺丰速运、顺丰快运、中通快递必填；要求一个没有字段可承载的商家码会让京东查询
  // 要么被前置拒绝、要么丢掉核验值后仍然出站。快递鸟 8002 的 CustomerName 才承载商家编码。
  assert.equal(tracking.resolveCarrier('kuaidi100', '京东物流')?.verification, null);
  assert.equal(tracking.resolveCarrier('kdniao', '京东物流')?.verification, 'customer');
  assert.deepEqual(tracking.resolveCarrier('kuaidi100', '中通快递'), { name: '中通快递', code: 'zhongtong', verification: 'phone' });
});

test('声明的核验字段都真的写进请求体', () => {
  const values = { phone: '13800001234', customer: '001K123450' };
  const carriers: CarriersModule = require('../cloudfunctions/sencheWarehouse/tracking/carriers.ts');
  let declared = 0;
  for (const carrier of carriers.CARRIERS) {
    for (const provider of ['kuaidi100', 'kdniao'] as const) {
      const match = tracking.resolveCarrier(provider, carrier.name);
      if (!match) throw new Error(`${provider}/${carrier.name} 应有编码`);
      const required = match.verification;
      if (!required) continue;
      declared += 1;
      const request = provider === 'kuaidi100'
        ? kuaidi100.buildRequest({
          credentials: KUAIDI100_CREDENTIALS, carrier: match.code, trackingNo: 'SF0000000000000',
          verification: { [required]: values[required] },
        })
        : kdniao.buildRequest({
          credentials: KDNIAO_CREDENTIALS, carrier: match.code, trackingNo: 'SF0000000000000',
          verification: { [required]: values[required] },
        });
      // 快递鸟对顺丰只收手机号后四位，其余按原值传输。
      const expected = provider === 'kdniao' && required === 'phone' ? values.phone.slice(-4) : values[required];
      assert.ok(decodeURIComponent(request.body).includes(expected), `${provider}/${carrier.name} 的 ${required} 未进入请求体`);
    }
  }
  assert.ok(declared >= 4, `声明的核验字段应覆盖到用例，当前 ${declared}`);
});

test('两家供应商的状态码归一到同一套状态，未知码停在待确认', () => {
  assert.equal(toStatus('kuaidi100', '1'), 'picked_up');
  assert.equal(toStatus('kuaidi100', 3), 'delivered');
  assert.equal(toStatus('kuaidi100', '5'), 'out_for_delivery');
  assert.equal(toStatus('kuaidi100', '2'), 'exception');
  assert.equal(toStatus('kuaidi100', '6'), 'returned');
  assert.equal(toStatus('kdniao', '2'), 'in_transit');
  assert.equal(toStatus('kdniao', 3), 'delivered');
  assert.equal(toStatus('kdniao', '7'), 'returned');
  assert.equal(toStatus('kuaidi100', '99'), 'unknown');
  assert.equal(toStatus('kdniao', undefined), 'unknown');
  assert.equal(tracking.LABELS.unknown, '状态待确认');
});

test('非法日历日期不进入轨迹，闰年 2 月 29 日保留', () => {
  assert.equal(events.toIso('2026-02-30 10:00:00'), '');
  assert.equal(events.toIso('2026-04-31 10:00:00'), '');
  assert.equal(events.toIso('2025-02-29 10:00:00'), '');
  assert.equal(events.toIso('2024-02-29 10:00:00'), '2024-02-29T10:00:00+08:00');
  assert.equal(events.toIso('2026-12-31 23:59:59'), '2026-12-31T23:59:59+08:00');
  assert.equal(events.toIso('2026-01-32 10:00:00'), '');
  assert.equal(events.toIso('2026-01-00 10:00:00'), '');
  const normalized = tracking.normalizeEvents([
    { time: '2026-02-30 10:00:00', description: '不存在的日期' },
    { time: '2026-11-20 09:00:00', description: '有效节点' },
  ], 'SF0000000000000');
  assert.deepEqual(normalized.map((event) => event.occurredAt), ['2026-11-20T09:00:00+08:00']);
});

// —— 供应商明确无轨迹 / 轨迹全部无效 / 部分有效 ——

const INVALID_TIME = '2026-02-30 10:00:00';
const VALID_TIME = '2026-11-20 09:00:00';

const KUAIDI100_ALL_INVALID = {
  state: '3',
  data: [
    { ftime: INVALID_TIME, context: '不存在的日期' },
    { time: '2026-04-31 08:00:00', context: '同样不存在' },
  ],
};
const KUAIDI100_PARTIAL = {
  state: '3',
  data: [
    { ftime: INVALID_TIME, context: '不存在的日期' },
    { ftime: VALID_TIME, context: '已签收，签收人：本人' },
  ],
};
const KDNIAO_ALL_INVALID = {
  Success: true,
  State: '3',
  Traces: [{ AcceptTime: INVALID_TIME, AcceptStation: '不存在的日期' }],
};
const KDNIAO_PARTIAL = {
  Success: true,
  State: '2',
  Traces: [
    { AcceptTime: INVALID_TIME, AcceptStation: '不存在的日期' },
    { AcceptTime: '2026-11-20 08:15:00', AcceptStation: '快件已到达杭州转运中心' },
  ],
};

test('两家供应商明确无轨迹时返回 NO_TRACE，不渲染样例或缓存轨迹', async () => {
  const kuaidi100NoResult = service(KUAIDI100_CONFIG, reply(fixture('kuaidi100-no-result.json')));
  const noResult = await kuaidi100NoResult.query(SF_PARCEL, { verification: PHONE });
  assert.equal(kuaidi100NoResult.calls.length, 1);
  assert.equal(noResult.outcome, 'NO_TRACE');
  assert.equal(noResult.source, 'provider');
  assert.equal(noResult.status, 'unknown');
  assert.deepEqual(noResult.events, []);
  assert.equal(noResult.lastEventAt, null);

  for (const name of ['kdniao-no-trace.json', 'kdniao-empty-traces.json']) {
    const kdniaoNoTrace = service(KDNIAO_CONFIG, reply(fixture(name)));
    const result = await kdniaoNoTrace.query(YTO_PARCEL);
    assert.equal(result.outcome, 'NO_TRACE', name);
    assert.equal(result.status, 'unknown', name);
    assert.deepEqual(result.events, [], name);
    assert.equal(result.lastEventAt, null, name);
    assert.equal(kdniaoNoTrace.calls.length, 1, name);
  }
});

test('供应商有数据但轨迹全部不可校验时归为上游错误，不冒充无轨迹', async () => {
  const cases = [
    { label: 'kuaidi100', config: KUAIDI100_CONFIG, parcel: SF_PARCEL, options: { verification: PHONE }, payload: KUAIDI100_ALL_INVALID },
    { label: 'kdniao', config: KDNIAO_CONFIG, parcel: YTO_PARCEL, options: {}, payload: KDNIAO_ALL_INVALID },
  ];
  for (const item of cases) {
    const reports: Array<{ stage: string; fields: Diagnostics }> = [];
    const { query, calls } = service(item.config, reply(item.payload), (stage: string, fields: Diagnostics) => {
      reports.push({ stage, fields });
    });
    await assert.rejects(query(item.parcel, item.options), (error: unknown) => {
      const failure = error as { code?: string; providerCode?: string; requestId?: string; message?: string };
      assert.equal(failure.code, 'UPSTREAM_ERROR', item.label);
      assert.equal(failure.providerCode, 'NO_VALID_TRACE', item.label);
      assert.equal(failure.requestId, 'req-001', item.label);
      assert.equal(failure.message, '物流服务暂时不可用，请稍后重试', item.label);
      return true;
    });
    assert.equal(calls.length, 1, item.label);
    assert.equal(reports.length, 1, item.label);
    assert.equal(reports[0].fields.outcome, 'FAILED', item.label);
    assert.equal(reports[0].fields.code, 'UPSTREAM_ERROR', item.label);
    assert.equal(reports[0].fields.providerCode, 'NO_VALID_TRACE', item.label);
    assert.equal(reports[0].fields.eventCount, 0, item.label);
    const logged = JSON.stringify(reports);
    assert.ok(!logged.includes(INVALID_TIME), `${item.label} 诊断不应带原始节点时间`);
    assert.ok(!logged.includes(item.parcel.trackingNo), `${item.label} 诊断不应带完整运单号`);
  }
});

test('部分轨迹不可校验时保留可校验节点，最近更新取有效节点', async () => {
  const kuaidi100Partial = service(KUAIDI100_CONFIG, reply(KUAIDI100_PARTIAL));
  const fromKuaidi100 = await kuaidi100Partial.query(SF_PARCEL, { verification: PHONE });
  assert.equal(fromKuaidi100.outcome, 'FOUND');
  assert.equal(fromKuaidi100.status, 'delivered');
  assert.deepEqual(fromKuaidi100.events.map((event) => event.occurredAt), ['2026-11-20T09:00:00+08:00']);
  assert.equal(fromKuaidi100.lastEventAt, '2026-11-20T09:00:00+08:00');

  const kdniaoPartial = service(KDNIAO_CONFIG, reply(KDNIAO_PARTIAL));
  const fromKdniao = await kdniaoPartial.query(YTO_PARCEL);
  assert.equal(fromKdniao.outcome, 'FOUND');
  assert.equal(fromKdniao.status, 'in_transit');
  assert.deepEqual(fromKdniao.events.map((event) => event.occurredAt), ['2026-11-20T08:15:00+08:00']);
  assert.equal(fromKdniao.lastEventAt, '2026-11-20T08:15:00+08:00');
  assert.ok(!JSON.stringify(fromKdniao).includes(INVALID_TIME));
});

test('同一包裹的请求格式与签名输入不随回包变化', async () => {
  const kuaidi100Bodies = await bodiesFor(KUAIDI100_CONFIG, SF_PARCEL, { verification: PHONE }, [
    fixture('kuaidi100-no-result.json'), KUAIDI100_ALL_INVALID, KUAIDI100_PARTIAL,
  ]);
  kuaidi100Bodies.forEach((body) => assert.equal(body, kuaidi100Bodies[0]));
  const param = decodeURIComponent(field(kuaidi100Bodies[0], 'param'));
  assert.equal(
    field(kuaidi100Bodies[0], 'sign'),
    kuaidi100.sign(param, KUAIDI100_CREDENTIALS.key, KUAIDI100_CREDENTIALS.customer),
  );
  assert.deepEqual(JSON.parse(param), { com: 'shunfeng', num: 'SF0000000000000', resultv2: '4', phone: '13800001234' });

  const kdniaoBodies = await bodiesFor(KDNIAO_CONFIG, YTO_PARCEL, {}, [
    fixture('kdniao-no-trace.json'), KDNIAO_ALL_INVALID, KDNIAO_PARTIAL,
  ]);
  kdniaoBodies.forEach((body) => assert.equal(body, kdniaoBodies[0]));
  const requestData = field(kdniaoBodies[0], 'RequestData');
  assert.equal(decodeURIComponent(field(kdniaoBodies[0], 'DataSign')), kdniao.sign(requestData, KDNIAO_CREDENTIALS.appKey));
  assert.deepEqual(JSON.parse(decodeURIComponent(requestData)), { ShipperCode: 'YTO', LogisticCode: 'YT0000000000000' });
});

test('快递100 成功回包：去重倒序、补齐时区、清理手机号与运单号', async () => {
  const { query, calls } = service(KUAIDI100_CONFIG, reply(fixture('kuaidi100-delivered.json')));
  const result: TrackingResult = await query({ carrier: '顺丰速运', trackingNo: 'sf 0000000000000' }, { verification: PHONE });
  assert.deepEqual(Object.keys(result).sort(), ['events', 'lastEventAt', 'outcome', 'queriedAt', 'requestId', 'source', 'status']);
  assert.equal(result.outcome, 'FOUND');
  assert.equal(result.source, 'provider');
  assert.equal(result.status, 'delivered');
  assert.equal(result.queriedAt, '2026-11-23T05:00:00.000Z');
  assert.equal(result.events.length, 4);
  assert.deepEqual(result.events.map((event) => event.occurredAt), [
    '2026-11-20T09:12:05+08:00',
    '2026-11-20T07:30:00+08:00',
    '2026-11-19T21:05:11+08:00',
    '2026-11-19T08:00:00+08:00',
  ]);
  assert.equal(result.lastEventAt, result.events[0].occurredAt);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('13800001234'));
  assert.ok(serialized.includes('138****1234'));
  assert.ok(!serialized.includes('SF0000000000000'));
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0].body), /"phone":"13800001234"/);
});

test('供应商明确无结果时返回无轨迹，不返回样例或缓存轨迹', async () => {
  const { query, calls } = service(KUAIDI100_CONFIG, reply(fixture('kuaidi100-no-result.json')));
  const result = await query(SF_PARCEL, { verification: PHONE });
  assert.equal(calls.length, 1);
  assert.equal(result.outcome, 'NO_TRACE');
  assert.equal(result.source, 'provider');
  assert.equal(result.status, 'unknown');
  assert.deepEqual(result.events, []);
  assert.equal(result.lastEventAt, null);
});

test('供应商业务失败只回业务提示和追踪 ID，原始原因留在脱敏诊断', async () => {
  const reports: Array<{ stage: string; fields: Diagnostics }> = [];
  const { query } = service(
    KUAIDI100_CONFIG,
    reply(fixture('kuaidi100-error-401.json')),
    (stage: string, fields: Diagnostics) => reports.push({ stage, fields }),
  );
  await assert.rejects(query(SF_PARCEL, { verification: PHONE }), (error: unknown) => {
    const failure = error as { code?: string; message?: string; requestId?: string };
    assert.equal(failure.code, 'UPSTREAM_ERROR');
    assert.equal(failure.message, '物流服务暂时不可用，请稍后重试');
    assert.equal(failure.requestId, 'req-001');
    assert.ok(!String(failure.message).includes('签名错误'));
    return true;
  });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].fields.providerCode, '401');
  assert.equal(reports[0].fields.outcome, 'FAILED');
  const logged = JSON.stringify(reports);
  assert.ok(!logged.includes('13800001234'));
  assert.ok(!logged.includes('SF0000000000000'));
  assert.ok(!logged.includes('签名错误'));
  assert.ok(logged.includes('SF0****00'));
});

test('上游超时统一归为超时类型：传输层中断与自己兜的超时都算，且不自动重试', async () => {
  const aborted = service(KUAIDI100_CONFIG, () => {
    const error = new Error('socket hang up');
    error.name = 'AbortError';
    throw error;
  });
  await assert.rejects(aborted.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_TIMEOUT' });

  const socketTimeout = service(KUAIDI100_CONFIG, () => {
    const error = new Error('socket timeout') as Error & { code?: string };
    error.code = 'ETIMEDOUT';
    throw error;
  });
  await assert.rejects(socketTimeout.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_TIMEOUT' });

  const hanging = service({ ...KUAIDI100_CONFIG, timeoutMs: 20 }, () => new Promise<OutboundResponse>(() => {}));
  const startedAt = Date.now();
  await assert.rejects(hanging.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_TIMEOUT' });
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal(hanging.calls.length, 1);
});

test('非 200、非法 JSON 与结构不合法都归为上游失败', async () => {
  const gatewayReports: Diagnostics[] = [];
  const gateway = service(KUAIDI100_CONFIG, reply('{}', 502), (_stage: string, fields: Diagnostics) => {
    gatewayReports.push(fields);
  });
  await assert.rejects(gateway.query(SF_PARCEL, { verification: PHONE }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'UPSTREAM_ERROR');
    assert.equal((error as { providerCode?: string }).providerCode, 'HTTP_502');
    return true;
  });
  assert.equal(gatewayReports[0].providerCode, 'HTTP_502');

  const htmlReports: Diagnostics[] = [];
  const html = service(KUAIDI100_CONFIG, reply('<html>gateway</html>'), (_stage: string, fields: Diagnostics) => {
    htmlReports.push(fields);
  });
  await assert.rejects(html.query(SF_PARCEL, { verification: PHONE }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'UPSTREAM_ERROR');
    assert.equal((error as { providerCode?: string }).providerCode, 'BAD_JSON');
    return true;
  });
  assert.equal(htmlReports[0].providerCode, 'BAD_JSON');

  const shape = service(KUAIDI100_CONFIG, reply({ message: 'ok' }));
  await assert.rejects(shape.query(SF_PARCEL, { verification: PHONE }), (error: unknown) => {
    assert.equal((error as { code?: string }).code, 'UPSTREAM_ERROR');
    assert.equal((error as { providerCode?: string }).providerCode, 'BAD_SHAPE');
    return true;
  });
});

test('快递鸟在途回包按轨迹时间倒序并映射运输中，请求带 8002 与签名', async () => {
  const { query, calls } = service(KDNIAO_CONFIG, reply(fixture('kdniao-in-transit.json')));
  const result = await query(YTO_PARCEL);
  assert.equal(result.outcome, 'FOUND');
  assert.equal(result.status, 'in_transit');
  assert.equal(result.events.length, 3);
  assert.equal(result.events[0].occurredAt, '2026-11-20T08:15:00+08:00');
  assert.equal(result.events[2].occurredAt, '2026-11-18T16:02:00+08:00');
  assert.match(calls[0].body, /RequestType=8002/);
  assert.match(calls[0].body, /DataSign=/);
  assert.equal(calls[0].timeoutMs, 50);
});

test('快递鸟京东缺商家码在前置拒绝，带上商家码才出站', async () => {
  const { query, calls } = service(KDNIAO_CONFIG, reply(fixture('kdniao-in-transit.json')));
  await assert.rejects(query({ carrier: '京东物流', trackingNo: 'JD0000000000000' }), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(calls.length, 0);
  const result = await query({ carrier: '京东物流', trackingNo: 'JD0000000000000' }, { verification: { customer: '001K123450' } });
  assert.equal(result.outcome, 'FOUND');
  assert.equal(calls.length, 1);
  assert.match(decodeURIComponent(calls[0].body), /"CustomerName":"001K123450"/);
});

test('快递鸟把无轨迹和单号错误分开处理', async () => {
  const noTrace = service(KDNIAO_CONFIG, reply(fixture('kdniao-no-trace.json')));
  const first = await noTrace.query(YTO_PARCEL);
  assert.equal(first.outcome, 'NO_TRACE');
  assert.deepEqual(first.events, []);

  const empty = service(KDNIAO_CONFIG, reply(fixture('kdniao-empty-traces.json')));
  assert.equal((await empty.query(YTO_PARCEL)).outcome, 'NO_TRACE');

  const missing = service(KDNIAO_CONFIG, reply(fixture('kdniao-error.json')));
  await assert.rejects(missing.query(YTO_PARCEL), { code: 'UPSTREAM_ERROR' });
});

test('缺运单号、未映射承运商、缺核验字段和未配置都在出站前拒绝', async () => {
  const configured = service(KUAIDI100_CONFIG, reply(fixture('kuaidi100-delivered.json')));
  await assert.rejects(configured.query({ carrier: '顺丰速运', trackingNo: '   ' }, { verification: PHONE }), { code: 'NO_TRACKING' });
  await assert.rejects(
    configured.query({ carrier: '其他快递', trackingNo: 'SF0000000000000' }, { verification: PHONE }),
    { code: 'UNSUPPORTED_CARRIER' },
  );
  await assert.rejects(configured.query(SF_PARCEL), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(configured.calls.length, 0);

  const unconfigured = service(null, reply(fixture('kuaidi100-delivered.json')));
  await assert.rejects(unconfigured.query(YTO_PARCEL), { code: 'PROVIDER_NOT_CONFIGURED' });
  assert.equal(unconfigured.calls.length, 0);
});

test('签名口径被固定，签名输入与请求体一致', () => {
  const request = kuaidi100.buildRequest({
    credentials: KUAIDI100_CREDENTIALS,
    carrier: 'shunfeng',
    trackingNo: 'SF0000000000000',
    verification: PHONE,
  });
  const signed = decodeURIComponent(/param=(.*)$/.exec(request.body)![1]);
  assert.equal(kuaidi100.sign(signed, 'test-key', 'test-customer'), '2295348B65DD75E17B0E776B5B341EF0');
  assert.equal(kuaidi100.sign('abc', 'k', 'c'), '56D171195F60689E6795380134F2D2FB');

  const express = kdniao.buildRequest({
    credentials: KDNIAO_CREDENTIALS,
    carrier: 'SF',
    trackingNo: 'SF0000000000000',
    verification: PHONE,
  });
  const encoded = /RequestData=([^&]+)/.exec(express.body)![1];
  assert.deepEqual(JSON.parse(decodeURIComponent(encoded)), {
    ShipperCode: 'SF', LogisticCode: 'SF0000000000000', CustomerName: '1234',
  });
  assert.equal(decodeURIComponent(/DataSign=([^&]+)/.exec(express.body)![1]), 'CATSkOxkB3x3xjU4YYkPNQ==');
});
