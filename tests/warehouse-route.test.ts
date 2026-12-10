import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../scripts/deploy/warehouse-route.ts';

type FetchCall = { input: string | URL | Request; init?: RequestInit };

const legacy = 'a'.repeat(64); // webLogin token shape
const access = 'b'.repeat(64);
const refresh = 'c'.repeat(64);
const combined = access + '.' + refresh; // auth.passwordLogin / auth.refresh shape

function stubFetch(t: { after: (fn: () => void) => void }) {
  const calls: FetchCall[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({ input, init });
    return new Response('upstream', {
      status: 200,
      headers: { 'content-type': 'text/html', 'set-cookie': 'senche_admin=x; Path=/mini' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  return calls;
}

function upstreamHeaders(calls: FetchCall[]): Headers {
  assert.equal(calls.length, 1);
  const init = calls[0].init;
  assert.ok(init);
  return new Headers(init.headers);
}

async function proxyGet(cookie: string | null, calls: FetchCall[]): Promise<Response> {
  const headers = new Headers({ origin: 'https://senche.space' });
  if (cookie !== null) headers.set('cookie', cookie);
  const request = new Request('https://senche.space/mini', { headers });
  return worker.fetch(request);
}

test('forwards the legacy senche_admin token cookie unchanged', async (t) => {
  const calls = stubFetch(t);
  await proxyGet('gateway=secret; senche_admin=' + legacy + '; other=1', calls);
  assert.equal(upstreamHeaders(calls).get('cookie'), 'senche_admin=' + legacy);
});

test('forwards the combined access.refresh cookie unchanged', async (t) => {
  const calls = stubFetch(t);
  await proxyGet('senche_admin=' + combined + '; gateway=secret', calls);
  assert.equal(upstreamHeaders(calls).get('cookie'), 'senche_admin=' + combined);
});

test('never leaks unrelated cookies to the warehouse origin', async (t) => {
  const calls = stubFetch(t);
  await proxyGet('session=gateway-credential; theme=dark', calls);
  const headers = upstreamHeaders(calls);
  assert.equal(headers.get('cookie'), null);
});

test('rejects duplicate senche_admin cookies as ambiguous', async (t) => {
  const calls = stubFetch(t);
  await proxyGet('senche_admin=' + legacy + '; senche_admin=' + combined, calls);
  assert.equal(upstreamHeaders(calls).get('cookie'), null);
});

test('rejects malformed cookie values without blocking the request', async (t) => {
  const calls = stubFetch(t);
  const malformed = [
    'senche_admin=' + legacy.slice(0, 63), // short token
    'senche_admin=' + legacy.toUpperCase(), // non-lowercase hex
    'senche_admin=' + access + '..', // broken pair separator
    'senche_admin=' + access + '.' + refresh + '.extra', // extra segment
    'senche_admin=' + combined + '=', // trailing garbage
    'senche_admin', // bare name without value
  ];
  for (const cookie of malformed) {
    calls.length = 0;
    await proxyGet(cookie, calls);
    assert.equal(upstreamHeaders(calls).get('cookie'), null, cookie);
  }
});

test('a valid cookie does not rescue a duplicate malformed pair', async (t) => {
  const calls = stubFetch(t);
  await proxyGet('senche_admin=zzz; senche_admin=' + combined, calls);
  assert.equal(upstreamHeaders(calls).get('cookie'), null);
});

test('keeps existing fallthrough and method behavior', async (t) => {
  const calls = stubFetch(t);
  // Non-matching path falls through with the original request untouched.
  const passThrough = new Request('https://senche.space/other', {
    headers: { cookie: 'session=gateway-credential' },
  });
  await worker.fetch(passThrough);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input, passThrough);
  assert.equal(calls[0].init, undefined);
  calls.length = 0;
  // Other hostnames are rejected outright.
  const miss = await worker.fetch(new Request('https://example.com/mini'));
  assert.equal(miss.status, 404);
  assert.equal(calls.length, 0);
  // Unsupported methods on /mini are rejected.
  const denied = await worker.fetch(new Request('https://senche.space/mini', { method: 'PUT' }));
  assert.equal(denied.status, 405);
  assert.equal(calls.length, 0);
});

test('POST still enforces origin and content type before proxying cookies', async (t) => {
  const calls = stubFetch(t);
  const bad = await worker.fetch(
    new Request('https://senche.space/mini', {
      method: 'POST',
      headers: {
        origin: 'https://evil.example',
        'content-type': 'application/json',
        cookie: 'senche_admin=' + combined,
      },
      body: '{}',
    }),
  );
  assert.equal(bad.status, 403);
  assert.equal(calls.length, 0);
  const good = await worker.fetch(
    new Request('https://senche.space/mini', {
      method: 'POST',
      headers: {
        origin: 'https://senche.space',
        'content-type': 'application/json',
        cookie: 'senche_admin=' + combined,
      },
      body: '{"action":"auth.refresh","args":[]}',
    }),
  );
  assert.equal(good.status, 200);
  assert.equal(upstreamHeaders(calls).get('cookie'), 'senche_admin=' + combined);
});

test('preview uses its configured Cloud Run origin and cannot fall back to the live warehouse', async t => {
  const calls = stubFetch(t);
  const origin = 'https://admin-next.senche.space';
  const incoming = new Request(origin + '/mini?asset=client', { headers: { cookie: 'senche_admin=' + combined } });
  for (const target of [undefined, 'http://internal', 'https://user:password@example.com', 'invalid']) {
    assert.equal((await worker.fetch(incoming, { WAREHOUSE_PREVIEW_ORIGIN:target })).status,503);
  }
  assert.equal((await worker.fetch(new Request(origin + '/other'))).status,404);
  assert.equal(calls.length,0);
  const config = { WAREHOUSE_PREVIEW_ORIGIN:'https://preview.example.com' };
  assert.equal((await worker.fetch(incoming, config)).status,200);
  assert.equal(String(calls[0].input),config.WAREHOUSE_PREVIEW_ORIGIN + '/mini?asset=client');
  assert.equal(upstreamHeaders(calls).get('cookie'),'senche_admin=' + combined);
  calls.length=0;
  await worker.fetch(new Request('https://senche.space/mini'),config);
  assert.match(String(calls[0].input),/^https:\/\/cloud1-[^/]+\/mini\/mini$/);
});
