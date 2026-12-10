import assert from 'node:assert/strict';
import test from 'node:test';
import { resolve } from 'node:path';
import { adminHttp } from '../cloudfunctions/sencheWarehouse/admin/http.ts';
import { createAdminHandler } from '../services/warehouse-server/admin.ts';

const base = 'https://senche.space/mini';
const directory = resolve('apps/web/src');
const json = { origin: new URL(base).origin, 'content-type': 'application/json' };
type Invoke = Parameters<typeof adminHttp>[1];
type Command = Parameters<Invoke>[0];
type WebContext = Parameters<Invoke>[1];

test('Cloud Run serves the warehouse page and preserves asset, HEAD and path handling', async () => {
  const serve = createAdminHandler({ adminHttp, base, directory, invoke: assert.fail });
  const page = await serve(new Request(base));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /森澈/);
  for (const asset of ['client', 'x6']) {
    const head = await serve(new Request(base + '/?asset=' + asset, { method: 'HEAD' }));
    assert.match(head.headers.get('content-type') ?? '', /javascript/);
    assert.equal(await head.text(), '');
  }
  assert.equal((await serve(new Request(base + '/subpath'))).status, 404);
});

test('Cloud Run preserves sessions and supplies only server-owned identity context', async () => {
  const tokens = { access_token: 'a'.repeat(64), refresh_token: 'b'.repeat(64) };
  const calls: { cmd: Command; web: WebContext }[] = [];
  const serve = createAdminHandler({ adminHttp, base, directory, invoke: async (cmd, web) => {
    calls.push({ cmd, web });
    return { ok: true, data: cmd.action === 'auth.passwordLogin' ? tokens : {} };
  } });
  const post = (action: string, headers: Record<string, string> = {}) => serve(new Request(base, {
    method: 'POST', headers: { ...json, ...headers }, body: JSON.stringify({ action, args: [] }),
  }));
  const login = await post('auth.passwordLogin');
  const cookie = login.headers.get('set-cookie')!.split(';')[0];
  assert.equal(cookie, 'senche_admin=' + tokens.access_token + '.' + tokens.refresh_token);
  assert.equal((await login.text()).includes(tokens.access_token), false);
  await post('auth.refresh', { cookie, 'x-forwarded-for': 'forged', 'x-openid': 'forged' });
  assert.equal(calls[1].web.credential, tokens.access_token);
  assert.equal(calls[1].web.refreshCredential, tokens.refresh_token);
  assert.equal(calls[1].web.rateKey, undefined);
  assert.equal('openId' in calls[1].web, false);
  assert.equal((await post('auth.refresh', { origin: 'https://other.example' })).status, 403);
  assert.equal(calls.length, 2);
});

test('Cloud Run caps streaming UTF-8 bytes before dispatch, independent of declared length', async () => {
  const serve = createAdminHandler({ adminHttp, base, directory, invoke: assert.fail });
  for (const length of [undefined, '4', '5600001']) {
    const headers: Record<string, string> = { ...json };
    if (length) headers['content-length'] = length;
    const request = new Request(base, { method: 'POST', headers, body: '森'.repeat(1_866_667) });
    const reply = await serve(request);
    assert.equal(reply.status, 413);
    assert.match(reply.headers.get('cache-control') ?? '', /no-store/);
  }
});
