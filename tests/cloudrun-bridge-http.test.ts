import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridgeHandler } from '../services/warehouse-server/bridge-http.mts';

const url = 'https://senche.space/api/auth/wechat';
const json = { 'content-type': 'application/json' };

function post(body: BodyInit, headers: Record<string, string> = json) {
  return new Request(url, { method: 'POST', headers, body, duplex: 'half' } as RequestInit);
}

test('bridge accepts a valid assertion and returns token data with no-store', async () => {
  const seen: string[] = [];
  const serve = createBridgeHandler(async (assertion) => {
    seen.push(assertion);
    return { ok: true, data: { access_token: 't'.repeat(64), expires_in: 7200 } };
  });
  const reply = await serve(post(JSON.stringify({ assertion: 'wechat-assertion' })));
  assert.equal(reply.status, 200);
  assert.match(reply.headers.get('content-type') ?? '', /application\/json/);
  assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await reply.json(), {
    ok: true, data: { access_token: 't'.repeat(64), expires_in: 7200 },
  });
  assert.deepEqual(seen, ['wechat-assertion']);
});

test('bridge rejects wrong path and wrong method with fixed codes', async () => {
  const wrongPath = await createBridgeHandler(async () => ({ ok: true, data: {} }))(
    post(JSON.stringify({ assertion: 'x' })),
  );
  const serve = createBridgeHandler(() => assert.fail('exchange must not run'));
  assert.equal((await serve(new Request(url + '/', {
    method: 'POST', headers: json, body: JSON.stringify({ assertion: 'x' }),
  }))).status, 404);
  assert.equal(wrongPath.status, 200);
  const other = await serve(new Request('https://senche.space/api/auth/other', {
    method: 'POST', headers: json, body: JSON.stringify({ assertion: 'x' }),
  }));
  assert.equal(other.status, 404);
  assert.match(other.headers.get('cache-control') ?? '', /no-store/);
  assert.deepEqual(await other.json(), { ok: false, code: 'NOT_FOUND' });
  for (const method of ['GET', 'PUT', 'DELETE']) {
    const reply = await serve(new Request(url, { method }));
    assert.equal(reply.status, 405);
    assert.equal(reply.headers.get('allow'), 'POST');
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await reply.json(), { ok: false, code: 'METHOD_NOT_ALLOWED' });
  }
});

test('bridge rejects missing or wrong content type', async () => {
  const serve = createBridgeHandler(() => assert.fail('exchange must not run'));
  for (const headers of [{}, { 'content-type': 'text/plain' }, { 'content-type': 'application/x-www-form-urlencoded' }]) {
    const reply = await serve(post(JSON.stringify({ assertion: 'x' }), headers));
    assert.equal(reply.status, 415);
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await reply.json(), { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE' });
  }
});

test('bridge rejects malformed bodies, extra fields and bad assertions without echoing them', async () => {
  const serve = createBridgeHandler(() => assert.fail('exchange must not run'));
  const bodies = [
    '', 'not json', 'null', '[]', '"assertion"', '42',
    JSON.stringify({}),
    JSON.stringify({ assertion: '' }),
    JSON.stringify({ assertion: 7 }),
    JSON.stringify({ assertion: null }),
    JSON.stringify({ assertion: 'x', extra: 'y' }),
    JSON.stringify({ assertion: 'x', other: {} }),
  ];
  for (const body of bodies) {
    const reply = await serve(post(body));
    assert.equal(reply.status, 400, body);
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
    const text = await reply.text();
    assert.deepEqual(JSON.parse(text), { ok: false, code: 'INVALID_REQUEST' });
    assert.equal(text.includes('assertion'), false);
  }
});

test('bridge caps streaming bodies at 16 KiB regardless of declared length', async () => {
  const serve = createBridgeHandler(() => assert.fail('exchange must not run'));
  const stream = (bytes: number) => new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });
  for (const bytes of [16 * 1024 + 1, 100_000]) {
    const reply = await serve(post(stream(bytes)));
    assert.equal(reply.status, 413);
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
    assert.deepEqual(await reply.json(), { ok: false, code: 'PAYLOAD_TOO_LARGE' });
  }
  const padded = '{"assertion":"' + 'x'.repeat(16 * 1024 - 16) + '"}';
  assert.equal(new TextEncoder().encode(padded).byteLength, 16 * 1024);
  const ok = createBridgeHandler(async () => ({ ok: true, data: {} }));
  assert.equal((await ok(post(padded))).status, 200);
});

test('bridge maps exchange denial and failure to fixed responses without leaks', async () => {
  const deny = createBridgeHandler(async () => ({
    ok: false, status: 403, code: 'INTERNAL_SECRET', data: { assertion: 'leak', detail: 'hidden' },
  }));
  const denied = await deny(post(JSON.stringify({ assertion: 'secret-assertion' })));
  assert.equal(denied.status, 403);
  assert.match(denied.headers.get('cache-control') ?? '', /no-store/);
  const deniedText = await denied.text();
  assert.deepEqual(JSON.parse(deniedText), { ok: false, code: 'AUTHENTICATION_FAILED' });
  for (const leak of ['secret-assertion', 'INTERNAL_SECRET', 'hidden', 'leak']) {
    assert.equal(deniedText.includes(leak), false);
  }

  const fallback = createBridgeHandler(async () => ({ ok: false }));
  assert.equal((await fallback(post(JSON.stringify({ assertion: 'x' })))).status, 401);

  const boom = createBridgeHandler(async () => { throw new Error('database password leaked'); });
  const failed = await boom(post(JSON.stringify({ assertion: 'x' })));
  assert.equal(failed.status, 503);
  assert.match(failed.headers.get('cache-control') ?? '', /no-store/);
  const failedText = await failed.text();
  assert.deepEqual(JSON.parse(failedText), { ok: false, code: 'SERVICE_UNAVAILABLE' });
  assert.equal(failedText.includes('database'), false);
});

test('bridge relays allowlisted shared-rpc denials with canonical status and message only', async () => {
  const expected = {
    PHONE_REQUIRED: [401, '请授权微信手机号'],
    ACCOUNT_DISABLED: [401, '账号已停用或移除'],
    ALLOWLIST_NOT_FOUND: [401, '手机号未在登录白名单'],
    ALLOWLIST_EXPIRED: [401, '白名单不在有效期内'],
    FORBIDDEN: [403, '账号尚未分配有效角色'],
    UNAUTHORIZED: [401, '登录已失效，请重新登录'],
    IDENTITY_CONFLICT: [409, '手机号或微信已绑定其他成员'],
    AUTH_SETUP: [503, '登录验证未配置'],
    UNAVAILABLE: [503, '暂时无法连接仓库，请重试'],
    PHONE_AUTH: [400, '手机号验证失败，请重新授权'],
  } as const;
  for (const [code, [status, message]] of Object.entries(expected)) {
    const serve = createBridgeHandler(async () => ({
      ok: false, status: 500, code, data: { message: 'crafted leak: secret-assertion' },
    }));
    const reply = await serve(post(JSON.stringify({ assertion: 'secret-assertion' })));
    assert.equal(reply.status, status, code);
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
    const text = await reply.text();
    assert.deepEqual(JSON.parse(text), { ok: false, code, message }, code);
    for (const leak of ['crafted', 'secret-assertion', '500']) {
      assert.equal(text.includes(leak), false, code);
    }
  }
});

test('bridge answers fixed 400 when the request body stream fails', async () => {
  const serve = createBridgeHandler(() => assert.fail('exchange must not run'));
  const failing = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"assertion":"x"'));
      controller.error(new Error('connection reset by peer'));
    },
  });
  const reply = await serve(post(failing));
  assert.equal(reply.status, 400);
  assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
  assert.match(reply.headers.get('content-type') ?? '', /application\/json/);
  const text = await reply.text();
  assert.deepEqual(JSON.parse(text), { ok: false, code: 'INVALID_REQUEST' });
  assert.equal(text.includes('connection reset'), false);
});

test('bridge accepts content type case-insensitively', async () => {
  const serve = createBridgeHandler(async () => ({ ok: true, data: {} }));
  const reply = await serve(post(JSON.stringify({ assertion: 'x' }), {
    'content-type': 'Application/JSON; charset=UTF-8',
  }));
  assert.equal(reply.status, 200);
});
