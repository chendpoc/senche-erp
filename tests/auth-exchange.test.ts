import test from 'node:test';
import assert from 'node:assert/strict';
import { exchangeErrorDetails, exchangeSession, isExchange } from '../cloudfunctions/sencheWarehouse/postgres/auth-exchange.ts';
import { verifyBridgeAssertion } from '../cloudfunctions/sencheWarehouse/postgres/bridge.ts';

const app = 'wx0d1335302a36aa18';
const key = 'test-exchange-signing-key'.repeat(2);
const origin = 'https://preview.example.com';
const openId = 'trusted-wechat-native-identity';

test('session exchange signs platform identity and never forwards client-supplied claims', async () => {
  let calls = 0;
  const request: typeof fetch = async (url, init) => {
    assert.equal(url, origin + '/api/auth/wechat');
    const body = JSON.parse(String(init?.body));
    // Only the signed assertion crosses the boundary: no raw openid, workspace or token from the client.
    assert.deepEqual(Object.keys(body), ['assertion']);
    const claims = verifyBridgeAssertion(body.assertion, app, key);
    assert.equal(claims.openid, openId);
    assert.equal(claims.operation, 'session');
    calls++;
    return Response.json({ ok: true, data: { access_token: 'token-value', permissions: ['samples.read'] } });
  };
  const result = await exchangeSession(
    'auth.exchange',
    [{ openid: 'spoofed', access_token: 'spoofed', workspace: 'another' }],
    { client: 'miniprogram', openId },
    app,
    origin,
    key,
    request,
  );
  assert.equal(result.ok, true);
  assert.equal(calls, 1);
});

test('refresh exchange posts the token instead of minting a new assertion', async () => {
  const token = 'refresh-token-value-0123456789';
  const request: typeof fetch = async (url, init) => {
    assert.equal(url, origin + '/api/auth/refresh');
    assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: token });
    return Response.json({ ok: true, data: { access_token: 'next', permissions: [] } });
  };
  const result = await exchangeSession(
    'auth.exchangeRefresh',
    [token],
    { client: 'miniprogram', openId },
    app,
    origin,
    key,
    request,
  );
  assert.equal(result.ok, true);
});

test('exchange refuses incomplete setup, foreign clients and malformed replies', async () => {
  const ok: typeof fetch = async () => Response.json({ ok: true, data: { access_token: 'a', permissions: [] } });
  const ctx = { client: 'miniprogram' as const, openId };
  assert.equal((await exchangeSession('auth.exchange', [{}], ctx, app, 'http://invalid.example', key, ok)).code, 'AUTH_SETUP');
  assert.equal((await exchangeSession('auth.exchange', [{}], ctx, app, origin, 'short', ok)).code, 'AUTH_SETUP');
  assert.equal((await exchangeSession('auth.exchange', [{}], { client: 'web' } as never, app, origin, key, ok)).code, 'UNAUTHORIZED');
  assert.equal((await exchangeSession('auth.exchange', 'x' as never, ctx, app, origin, key, ok)).code, 'INVALID_INPUT');
  // A reply that looks successful but carries no usable credential must not reach the client.
  const hollow: typeof fetch = async () => Response.json({ ok: true, data: { access_token: 'a' } });
  assert.equal((await exchangeSession('auth.exchange', [{}], ctx, app, origin, key, hollow)).code, 'UNAVAILABLE');
});

test('exchange rejects tokens that cannot be refresh credentials', async () => {
  const ok: typeof fetch = async () => Response.json({ ok: true, data: { access_token: 'a', permissions: [] } });
  const ctx = { client: 'miniprogram' as const, openId };
  assert.equal((await exchangeSession('auth.exchangeRefresh', [''], ctx, app, origin, key, ok)).code, 'INVALID_INPUT');
  assert.equal((await exchangeSession('auth.exchangeRefresh', ['short'], ctx, app, origin, key, ok)).code, 'INVALID_INPUT');
  assert.equal((await exchangeSession('auth.exchangeRefresh', [42 as never], ctx, app, origin, key, ok)).code, 'INVALID_INPUT');
});

test('only the named actions route to the exchange channel', () => {
  assert.equal(isExchange('auth.exchange'), true);
  assert.equal(isExchange('auth.exchangeRefresh'), true);
  assert.equal(isExchange('auth.wechat'), false);
  assert.equal(isExchange('saveSample'), false);
});

test('phone failures separate setup, availability and re-authorization without leaking the code', async () => {
  const upstream: typeof fetch = async () => Response.json({ ok: true, data: { access_token: 'a', permissions: [] } });
  const ctx = { client: 'miniprogram' as const, openId };
  const secret = 'wechat-app-secret-0123456789abcdef';
  const code = 'phone-code-' + 'a'.repeat(40);
  const captured: string[] = [];
  const record = (...values: unknown[]) => { captured.push(values.map(String).join(' ')); };
  const console_ = { log: console.log, error: console.error };
  console.log = record;
  console.error = record;
  try {
    const run = async (getPhoneNumber: () => Promise<never>, errorCode: string) => {
      const result = await exchangeSession('auth.exchange', [{ code }], { ...ctx, getPhoneNumber }, app, origin, key, upstream);
      assert.equal(result.code, errorCode);
    };
    await run(async () => { throw Object.assign(new Error('wechat phone token 40125'), { stage: 'token', errcode: 40125 }); }, 'AUTH_SETUP');
    await run(async () => { throw Object.assign(new Error('wechat phone network'), { stage: 'network' }); }, 'UNAVAILABLE');
    await run(async () => { throw Object.assign(new Error('wechat phone phone 40029'), { stage: 'phone', errcode: 40029 }); }, 'PHONE_AUTH');
    // A number the server cannot accept still must not reach the upstream exchange.
    let forwarded = 0;
    const denied: typeof fetch = async () => { forwarded += 1; return upstream('https://example.com'); };
    const result = await exchangeSession('auth.exchange', [{ code }],
      { ...ctx, getPhoneNumber: async () => ({ countryCode: '852', purePhoneNumber: '13800001234' }) },
      app, origin, key, denied);
    assert.equal(result.code, 'PHONE_AUTH');
    assert.equal(forwarded, 0);
  } finally {
    console.log = console_.log;
    console.error = console_.error;
  }
  assert.ok(captured.some(line => line.includes('auth.exchange.phone.error')));
  for (const line of captured) assert.ok(!line.includes(code) && !line.includes(secret), line);
});

test('exchange diagnostics retain useful context without leaking credentials', () => {
  const token = 'sensitive-token-'.repeat(4);
  const details = exchangeErrorDetails({
    errCode: -501001,
    errMsg: `phonenumber.getPhoneNumber:fail ${token} 13800001234`,
    response: { status: 500 },
    cause: { code: 'UPSTREAM_FAILURE', message: 'upstream rejected the request' },
  });
  assert.equal(details.code, '-501001');
  assert.equal(details.status, '500');
  assert.equal(details.causeCode, 'UPSTREAM_FAILURE');
  assert.equal(details.causeMessage, 'upstream rejected the request');
  assert.ok(!details.message.includes(token));
  assert.ok(!details.message.includes('13800001234'));
  assert.match(details.message, /<redacted>/);
  assert.match(details.message, /<phone>/);
});
