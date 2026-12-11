import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sharedMiniStage, supportsSharedMiniStage } from '../cloudfunctions/sencheWarehouse/postgres/shared-mini-stage.ts';
import { writeFingerprint } from '../cloudfunctions/sencheWarehouse/postgres/stage-write.ts';

const env = 'combined-pony-d8g6eu28363d20b29';
const workspace = '65bfcd63b4754c74';
const openId = 'trusted-wx-fixture-admin';
const accessToken = 'a'.repeat(64);
const secret = 'shared-mini-stage-secret'.repeat(2);
const ctx = { client: 'miniprogram' as const, openId, accessToken };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

test('shared mini stage only routes material actions for the approved environment', () => {
  for (const action of ['samples.list', 'samples.create', 'samples.update', 'inbound.confirm', 'master.shelves.delete', 'audit.list'])
    assert.equal(supportsSharedMiniStage(env, action), true, action);
  for (const action of ['rbac.users.list', 'rbac.users.create', 'getSnapshot', 'auth.exchange', 'excel.ledger'])
    assert.equal(supportsSharedMiniStage(env, action), false, action);
  assert.equal(supportsSharedMiniStage('other-environment', 'samples.list'), false);
});

test('shared mini stage verifies identity and preserves write idempotency', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push({ url: String(url), body });
    if (String(url).endsWith('/rpc/senche_stage_auth_v1')) {
      assert.deepEqual(body, {
        workspace,
        operation: 'profile',
        input: { access: hash(accessToken), client: 'miniprogram' },
      });
      return Response.json({ user: { id: 'admin' }, access: [], identity: hash(openId) });
    }
    assert.ok(String(url).endsWith('/rpc/senche_material_v1'));
    return Response.json({ id: 'sample', version: 3 });
  };
  const input = { id: 'sample', version: 2, name: '更新' };
  const result = await sharedMiniStage(
    { action: 'samples.update', args: [input, 'update-1'] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: true, data: { id: 'sample', version: 3 } });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].body, {
    workspace,
    access_hash: hash(accessToken),
    client: 'miniprogram',
    operation: 'samples.update',
    input,
    request_key: 'update-1',
    fingerprint: writeFingerprint(input, secret),
  });
});

test('shared mini stage maps reads without write idempotency fields', async () => {
  let material: Record<string, unknown> | undefined;
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    if (String(url).endsWith('/rpc/senche_stage_auth_v1'))
      return Response.json({ identity: hash(openId) });
    material = body;
    return Response.json({ rows: [], page: 1, pageSize: 200, hasMore: false });
  };
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{ pageSize: 200 }] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(material, {
    workspace,
    access_hash: hash(accessToken),
    client: 'miniprogram',
    operation: 'samples.list',
    input: { pageSize: 200 },
    request_key: null,
    fingerprint: null,
  });
});

test('shared mini stage rejects an identity mismatch before the business call', async () => {
  let calls = 0;
  const request: typeof fetch = async () => {
    calls += 1;
    return Response.json({ identity: hash('another-openid-fixture') });
  };
  const result = await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: false, status: 401, code: 'UNAUTHORIZED', message: '登录已失效，请重新登录' });
  assert.equal(calls, 1);
});

test('shared mini stage preserves gateway business errors and rejects bad arguments offline', async () => {
  const request: typeof fetch = async url => {
    if (String(url).endsWith('/rpc/senche_stage_auth_v1')) return Response.json({ identity: hash(openId) });
    return Response.json({ code: 'P0001', message: 'VERSION_CONFLICT' }, { status: 400 });
  };
  const conflict = await sharedMiniStage(
    { action: 'samples.update', args: [{ id: 'sample', version: 2 }, 'update-1'] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(conflict, { ok: false, status: 409, code: 'VERSION_CONFLICT', message: '记录已更新，请刷新后重试' });

  const noRequest: typeof fetch = async () => { throw new Error('unexpected network request'); };
  assert.equal((await sharedMiniStage(
    { action: 'samples.create', args: [{ name: '缺少幂等键' }] }, ctx, workspace, 'service-key', secret, noRequest,
  )).code, 'INVALID_ARGUMENT');
  assert.equal((await sharedMiniStage(
    { action: 'rbac.users.list', args: [{}] }, ctx, workspace, 'service-key', secret, noRequest,
  )).code, 'INVALID_ARGUMENT');
  assert.equal((await sharedMiniStage(
    { action: 'samples.list', args: [{}] }, ctx, workspace, undefined, secret, noRequest,
  )).code, 'AUTH_SETUP');
});
