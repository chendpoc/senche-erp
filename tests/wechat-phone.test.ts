import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWechatPhoneService,
  wechatPhoneFailureCode,
  WechatPhoneError,
} from '../cloudfunctions/sencheWarehouse/postgres/wechat-phone.ts';

const appId = 'wx0d1335302a36aa18';
const secret = 'wechat-app-secret-0123456789abcdef';
const token = 'token-value-0123456789abcdefghijklmnop';
const code = 'phone-code-' + 'a'.repeat(40);
const phoneInfo = {
  phoneNumber: '+8613800001234',
  purePhoneNumber: '13800001234',
  countryCode: '86',
  watermark: { timestamp: 1_700_000_000, appid: appId },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Call = { url: string; body: Record<string, unknown> };
type Reply = (call: Call, index: number) => Response | Promise<Response>;

function harness(reply: Reply, options: { secret?: string; start?: number } = {}) {
  const calls: Call[] = [];
  const logs: { stage: string; details: Record<string, unknown> }[] = [];
  let clock = options.start ?? 0;
  const service = createWechatPhoneService({
    appId,
    ...(options.secret === undefined ? { appSecret: secret } : { appSecret: options.secret }),
    now: () => clock,
    log: (stage, details) => logs.push({ stage, details }),
    request: async (url, init) => {
      const call = { url: String(url), body: JSON.parse(String(init?.body)) };
      calls.push(call);
      return reply(call, calls.length - 1);
    },
  });
  const tokenCalls = () => calls.filter((call) => call.url.includes('/cgi-bin/stable_token'));
  const phoneCalls = () => calls.filter((call) => call.url.includes('/wxa/business/getuserphonenumber'));
  return { service, calls, logs, tokenCalls, phoneCalls, advance: (ms: number) => { clock += ms; } };
}

const okToken = () => json({ access_token: token, expires_in: 7200 });
const okPhone = () => json({ errcode: 0, errmsg: 'ok', phone_info: phoneInfo });

test('a verified number comes from the official HTTPS exchange and only the code is submitted', async () => {
  const h = harness((call) => (call.url.includes('stable_token') ? okToken() : okPhone()));
  const phone = await h.service.getPhoneNumber(code);
  assert.deepEqual(phone, { countryCode: '86', purePhoneNumber: '13800001234' });
  assert.deepEqual(h.tokenCalls()[0].body, {
    grant_type: 'client_credential', appid: appId, secret, force_refresh: false,
  });
  // The phone request carries the credential in the query and nothing but the one-time code in the body.
  assert.deepEqual(h.phoneCalls()[0].body, { code });
  assert.equal(h.phoneCalls()[0].url, 'https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=' + token);
});

test('the access token is cached per instance and refreshed before it expires', async () => {
  let issued = 0;
  const h = harness((call) => {
    if (!call.url.includes('stable_token')) return okPhone();
    issued += 1;
    return json({ access_token: token + issued, expires_in: 7200 });
  });
  await h.service.getPhoneNumber(code);
  await h.service.getPhoneNumber(code);
  assert.equal(h.tokenCalls().length, 1, '有效期内不得重复取凭据');
  // 7200 秒有效期、提前 5 分钟刷新：第 6900 秒之前仍用缓存。
  h.advance(6_899_999);
  await h.service.getPhoneNumber(code);
  assert.equal(h.tokenCalls().length, 1);
  h.advance(1);
  await h.service.getPhoneNumber(code);
  assert.equal(h.tokenCalls().length, 2, '到期前必须刷新');
  assert.equal(h.phoneCalls().at(-1)?.url.endsWith(token + '2'), true);
});

test('a short lived credential refreshes at half its lifetime instead of five minutes early', async () => {
  const h = harness((call) =>
    call.url.includes('stable_token') ? json({ access_token: token, expires_in: 60 }) : okPhone());
  await h.service.getPhoneNumber(code);
  h.advance(29_999);
  await h.service.getPhoneNumber(code);
  assert.equal(h.tokenCalls().length, 1);
  h.advance(1);
  await h.service.getPhoneNumber(code);
  assert.equal(h.tokenCalls().length, 2);
});

test('concurrent authorizations share one credential request', async () => {
  const h = harness(async (call) => {
    if (!call.url.includes('stable_token')) return okPhone();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return okToken();
  });
  await Promise.all([h.service.getPhoneNumber(code), h.service.getPhoneNumber(code), h.service.getPhoneNumber(code)]);
  assert.equal(h.tokenCalls().length, 1);
  assert.equal(h.phoneCalls().length, 3);
});

test('a rejected credential is replaced once without spending the code twice over', async () => {
  let rejected = false;
  const h = harness((call) => {
    if (call.url.includes('stable_token')) return okToken();
    if (rejected) return okPhone();
    rejected = true;
    return json({ errcode: 40001, errmsg: 'invalid credential' });
  });
  await h.service.getPhoneNumber(code);
  assert.equal(h.phoneCalls().length, 2);
  assert.equal(h.tokenCalls().length, 2, '被拒的凭据必须作废后重取');
  // 换凭据只再提交一次：第二次仍被拒就停下，不反复消费同一条 code。
  const second = harness((call) =>
    call.url.includes('stable_token') ? okToken() : json({ errcode: 40001, errmsg: 'invalid credential' }));
  await assert.rejects(second.service.getPhoneNumber(code));
  assert.equal(second.phoneCalls().length, 2);
  assert.equal(second.tokenCalls().length, 2);
});

test('an ambiguous failure never resubmits the one-time code', async () => {
  for (const reply of [
    () => { throw new Error('socket hang up'); },
    () => new Response('upstream', { status: 502 }),
    () => new Response('not json', { status: 200 }),
    () => json({ errcode: -1, errmsg: 'system error' }),
  ] as const) {
    const h = harness((call) => (call.url.includes('stable_token') ? okToken() : reply(call, 0)));
    await assert.rejects(h.service.getPhoneNumber(code));
    assert.equal(h.phoneCalls().length, 1);
  }
});

test('setup problems, transient failures and re-authorization stay distinguishable', async () => {
  const cases: { stage: 'token' | 'phone'; errcode: number; code: string }[] = [
    { stage: 'token', errcode: 40125, code: 'AUTH_SETUP' },
    { stage: 'token', errcode: 40013, code: 'AUTH_SETUP' },
    { stage: 'token', errcode: 40002, code: 'AUTH_SETUP' },
    { stage: 'token', errcode: 40164, code: 'AUTH_SETUP' },
    { stage: 'token', errcode: -1, code: 'UNAVAILABLE' },
    { stage: 'token', errcode: 45011, code: 'UNAVAILABLE' },
    { stage: 'phone', errcode: 40029, code: 'PHONE_AUTH' },
    { stage: 'phone', errcode: 45009, code: 'PHONE_AUTH' },
  ];
  for (const item of cases) {
    const h = harness((call) =>
      call.url.includes('stable_token') && item.stage === 'token'
        ? json({ errcode: item.errcode, errmsg: 'wechat rejected the request' })
        : call.url.includes('stable_token') ? okToken() : json({ errcode: item.errcode, errmsg: 'wechat rejected the request' }));
    const error = await h.service.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
    assert.ok(error instanceof WechatPhoneError);
    assert.equal(error.stage, item.stage);
    assert.equal(error.errcode, item.errcode);
    assert.equal(wechatPhoneFailureCode(error), item.code);
  }
  assert.equal(wechatPhoneFailureCode(new WechatPhoneError('setup')), 'AUTH_SETUP');
  assert.equal(wechatPhoneFailureCode(new WechatPhoneError('network')), 'UNAVAILABLE');
  assert.equal(wechatPhoneFailureCode(new Error('unrelated')), 'PHONE_AUTH');
});

test('a response without usable fields or with a foreign watermark is refused', async () => {
  const variants: unknown[] = [
    { errcode: 0, errmsg: 'ok' },
    { errcode: 0, phone_info: { countryCode: '86' } },
    { errcode: 0, phone_info: { purePhoneNumber: '13800001234' } },
    { errcode: 0, phone_info: { ...phoneInfo, watermark: { appid: 'wx0000000000000000' } } },
    { errcode: 0, phone_info: { ...phoneInfo, watermark: undefined } },
    { errcode: 0, phone_info: { ...phoneInfo, countryCode: 86 } },
  ];
  for (const body of variants) {
    const h = harness((call) => (call.url.includes('stable_token') ? okToken() : json(body)));
    const error = await h.service.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
    assert.ok(error instanceof WechatPhoneError, JSON.stringify(body));
    assert.equal(error.stage, 'response');
    assert.equal(wechatPhoneFailureCode(error), 'PHONE_AUTH');
  }
});

test('an unusable credential response and a missing secret never reach WeChat', async () => {
  for (const body of [{ errcode: 0 }, { access_token: 'short', expires_in: 7200 }, { access_token: token, expires_in: 0 }]) {
    const h = harness(() => json(body));
    const error = await h.service.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
    assert.equal((error as WechatPhoneError).stage, 'token');
    assert.equal(h.phoneCalls().length, 0);
  }
  const unconfigured = harness(() => okToken(), { secret: '' });
  const error = await unconfigured.service.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
  assert.equal((error as WechatPhoneError).stage, 'setup');
  assert.equal(wechatPhoneFailureCode(error), 'AUTH_SETUP');
  assert.equal(unconfigured.calls.length, 0);
  for (const invalid of ['', 'x'.repeat(1025), 42 as unknown as string]) {
    const h = harness(() => okToken());
    await assert.rejects(h.service.getPhoneNumber(invalid));
    assert.equal(h.calls.length, 0);
  }
});

test('the secret is read at the point of use, not captured when the service is created', async () => {
  let current = secret;
  const calls: string[] = [];
  const service = createWechatPhoneService({
    appId,
    appSecret: () => current,
    request: async (url, init) => {
      calls.push(String(url));
      if (url.includes('stable_token')) {
        // A stale secret must surface as a setup failure, not a silent success.
        return JSON.parse(String(init?.body)).secret === secret
          ? okToken() : json({ errcode: 40125, errmsg: 'invalid appsecret' });
      }
      return okPhone();
    },
  });
  await service.getPhoneNumber(code);
  current = 'rotated-secret-0123456789abcdef';
  const error = await service.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
  // The cached token still serves the request; only a refreshed credential sees the new secret.
  assert.equal(error, null);
  assert.equal(calls.filter((url) => url.includes('stable_token')).length, 1);
  const fresh = createWechatPhoneService({
    appId,
    appSecret: () => current,
    request: async () => json({ errcode: 40125, errmsg: 'invalid appsecret' }),
  });
  const rejected = await fresh.getPhoneNumber(code).then(() => null, (reason: unknown) => reason);
  assert.equal(wechatPhoneFailureCode(rejected), 'AUTH_SETUP');
});

test('diagnostics carry the stage and error code without secret, token, number or code', async () => {
  const h = harness((call) => {
    if (call.url.includes('stable_token')) return okToken();
    return json({ errcode: 40029, errmsg: 'invalid code ' + code + ' ' + phoneInfo.purePhoneNumber });
  });
  await assert.rejects(h.service.getPhoneNumber(code));
  const serialized = JSON.stringify(h.logs);
  for (const leak of [secret, token, code, phoneInfo.purePhoneNumber, phoneInfo.phoneNumber]) {
    assert.ok(!serialized.includes(leak), '日志不得包含 ' + leak.slice(0, 12));
  }
  assert.ok(h.logs.some((entry) => entry.stage === 'phone.start' && entry.details.codeLength === code.length));
  assert.ok(h.logs.some((entry) => entry.stage === 'phone.error' && entry.details.stage === 'phone' && entry.details.errcode === 40029));

  const fine = harness((call) => (call.url.includes('stable_token') ? okToken() : okPhone()));
  await fine.service.getPhoneNumber(code);
  const ok = JSON.stringify(fine.logs);
  for (const leak of [secret, token, code, phoneInfo.purePhoneNumber]) assert.ok(!ok.includes(leak));
  assert.ok(fine.logs.some((entry) => entry.stage === 'phone.response' && entry.details.watermarkMatches === true));
});
