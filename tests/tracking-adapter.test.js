const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { readFileSync } = require('node:fs');
const tracking = require('../cloudfunctions/sencheWarehouse/tracking');
const kuaidi100 = require('../cloudfunctions/sencheWarehouse/tracking/providers/kuaidi100');
const kdniao = require('../cloudfunctions/sencheWarehouse/tracking/providers/kdniao');
const { readTrackingConfig } = require('../cloudfunctions/sencheWarehouse/tracking/config');
const { toStatus } = require('../cloudfunctions/sencheWarehouse/tracking/status');

const fixture = (name) => JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'tracking', name), 'utf8'));
const PHONE = { phone: '13800001234' };
const SF_PARCEL = { carrier: '顺丰速运', trackingNo: 'SF0000000000000' };
const YTO_PARCEL = { carrier: '圆通速递', trackingNo: 'YT0000000000000' };
const KUAIDI100_CONFIG = {
  provider: 'kuaidi100',
  credentials: { customer: 'test-customer', key: 'test-key' },
  timeoutMs: 50,
};
const KDNIAO_CONFIG = {
  provider: 'kdniao',
  credentials: { eBusinessId: '1000000', appKey: 'test-app-key' },
  timeoutMs: 50,
};
const clock = () => new Date('2026-11-23T05:00:00.000Z');

function service(config, respond, report) {
  const calls = [];
  let sequence = 0;
  const query = tracking.createTrackingService({
    config,
    http: async (request) => {
      calls.push(request);
      return respond(request, calls.length);
    },
    clock,
    nextRequestId: () => 'req-' + String(++sequence).padStart(3, '0'),
    report,
  });
  return { query, calls };
}

const reply = (payload, status = 200) => () => ({
  status,
  body: typeof payload === 'string' ? payload : JSON.stringify(payload),
});

test('配置只在启用且凭据齐全时生效，超时时长限制在 1–8 秒', () => {
  const credentials = { SENCHE_TRACKING_KUAIDI100_CUSTOMER: 'c', SENCHE_TRACKING_KUAIDI100_KEY: 'k' };
  assert.equal(readTrackingConfig({}), null);
  assert.equal(readTrackingConfig({ SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100' }), null);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '0', SENCHE_TRACKING_PROVIDER: 'kuaidi100',
  }), null);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100',
  }).timeoutMs, 3000);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: 'true', SENCHE_TRACKING_PROVIDER: 'KUAIDI100',
  }).provider, 'kuaidi100');
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100', SENCHE_TRACKING_TIMEOUT_MS: '25000',
  }).timeoutMs, 8000);
  assert.equal(readTrackingConfig({
    ...credentials, SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kuaidi100', SENCHE_TRACKING_TIMEOUT_MS: '60',
  }).timeoutMs, 1000);
  assert.equal(readTrackingConfig({
    SENCHE_TRACKING_ENABLED: '1', SENCHE_TRACKING_PROVIDER: 'kdniao', SENCHE_TRACKING_KUAIDI100_CUSTOMER: 'c',
  }), null);
});

test('表单里的承运商都能映射到两家供应商，其他快递与未登记承运商不可查', () => {
  ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS'].forEach((name) => {
    assert.ok(tracking.resolveCarrier('kuaidi100', name).code, name);
    assert.ok(tracking.resolveCarrier('kdniao', name).code, name);
  });
  assert.equal(tracking.resolveCarrier('kuaidi100', '其他快递'), null);
  assert.equal(tracking.resolveCarrier('kdniao', '其他快递'), null);
  assert.equal(tracking.resolveCarrier('kdniao', '德邦快递'), null);
  assert.equal(tracking.resolveCarrier('kuaidi100', '顺丰速运').verification, 'phone');
  assert.equal(tracking.resolveCarrier('kuaidi100', '圆通速递').verification, null);
  assert.equal(tracking.resolveCarrier('kdniao', '京东物流').verification, 'customer');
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

test('快递100 成功回包：去重倒序、补齐时区、清理手机号与运单号', async () => {
  const { query, calls } = service(KUAIDI100_CONFIG, reply(fixture('kuaidi100-delivered.json')));
  const result = await query({ carrier: '顺丰速运', trackingNo: 'sf 0000000000000' }, { verification: PHONE });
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
  const reports = [];
  const { query } = service(
    KUAIDI100_CONFIG,
    reply(fixture('kuaidi100-error-401.json')),
    (stage, fields) => reports.push({ stage, fields }),
  );
  await assert.rejects(query(SF_PARCEL, { verification: PHONE }), (error) => {
    assert.equal(error.code, 'UPSTREAM_ERROR');
    assert.equal(error.message, '物流服务暂时不可用，请稍后重试');
    assert.equal(error.requestId, 'req-001');
    assert.ok(!error.message.includes('签名错误'));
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
    const error = new Error('socket timeout');
    error.code = 'ETIMEDOUT';
    throw error;
  });
  await assert.rejects(socketTimeout.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_TIMEOUT' });

  const hanging = service({ ...KUAIDI100_CONFIG, timeoutMs: 20 }, () => new Promise(() => {}));
  const startedAt = Date.now();
  await assert.rejects(hanging.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_TIMEOUT' });
  assert.ok(Date.now() - startedAt < 1000);
  assert.equal(hanging.calls.length, 1);
});

test('非 200、非法 JSON 与结构不合法都归为上游失败', async () => {
  const gateway = service(KUAIDI100_CONFIG, reply('{}', 502));
  await assert.rejects(gateway.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_ERROR' });

  const html = service(KUAIDI100_CONFIG, reply('<html>gateway</html>'));
  await assert.rejects(html.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_ERROR' });

  const shape = service(KUAIDI100_CONFIG, reply({ message: 'ok' }));
  await assert.rejects(shape.query(SF_PARCEL, { verification: PHONE }), { code: 'UPSTREAM_ERROR' });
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
  await assert.rejects(configured.query({ carrier: '其他快递', trackingNo: 'SF0000000000000' }, { verification: PHONE }), { code: 'UNSUPPORTED_CARRIER' });
  await assert.rejects(configured.query(SF_PARCEL), { code: 'VERIFICATION_REQUIRED' });
  assert.equal(configured.calls.length, 0);

  const unconfigured = service(null, reply(fixture('kuaidi100-delivered.json')));
  await assert.rejects(unconfigured.query(YTO_PARCEL), { code: 'PROVIDER_NOT_CONFIGURED' });
  assert.equal(unconfigured.calls.length, 0);
});

test('签名口径被固定，签名输入与请求体一致', () => {
  const request = kuaidi100.buildRequest({
    credentials: { customer: 'test-customer', key: 'test-key' },
    carrier: 'shunfeng',
    trackingNo: 'SF0000000000000',
    verification: PHONE,
  });
  const signed = decodeURIComponent(/param=(.*)$/.exec(request.body)[1]);
  assert.equal(kuaidi100.sign(signed, 'test-key', 'test-customer'), '2295348B65DD75E17B0E776B5B341EF0');
  assert.equal(kuaidi100.sign('abc', 'k', 'c'), '56D171195F60689E6795380134F2D2FB');

  const express = kdniao.buildRequest({
    credentials: { eBusinessId: '1000000', appKey: 'test-app-key' },
    carrier: 'SF',
    trackingNo: 'SF0000000000000',
    verification: PHONE,
  });
  const encoded = /RequestData=([^&]+)/.exec(express.body)[1];
  assert.deepEqual(JSON.parse(decodeURIComponent(encoded)), {
    ShipperCode: 'SF', LogisticCode: 'SF0000000000000', CustomerName: '1234',
  });
  assert.equal(decodeURIComponent(/DataSign=([^&]+)/.exec(express.body)[1]), 'CATSkOxkB3x3xjU4YYkPNQ==');
});
