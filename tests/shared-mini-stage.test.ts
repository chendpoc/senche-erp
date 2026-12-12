import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { basicExcelPreviewResult, miniExcelPreviewBytes } from '../packages/database/src/basic-excel-import.ts';
import { sharedMiniStage, supportsSharedMiniStage } from '../packages/database/src/shared-mini-stage.ts';
import { writeFingerprint } from '../packages/database/src/stage-write.ts';

const env = 'combined-pony-d8g6eu28363d20b29';
const workspace = '65bfcd63b4754c74';
const openId = 'trusted-wx-fixture-admin';
const appId = 'wx0d1335302a36aa18';
const secret = 'shared-mini-stage-secret'.repeat(2);
const ctx = { client: 'miniprogram' as const, appId, openId };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

test('shared mini stage only routes material actions for the approved environment', () => {
  for (const action of ['samples.list', 'samples.create', 'samples.update', 'inbound.confirm', 'master.shelves.delete', 'audit.list'])
    assert.equal(supportsSharedMiniStage(env, action), true, action);
  assert.equal(supportsSharedMiniStage(env, 'excel.ledgerWorkbook'), true);
  for (const action of ['rbac.users.list', 'rbac.users.create', 'getSnapshot', 'auth.exchange'])
    assert.equal(supportsSharedMiniStage(env, action), false, action);
  assert.equal(supportsSharedMiniStage('other-environment', 'samples.list'), false);
});

test('shared mini stage verifies identity and preserves write idempotency', async () => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const request: typeof fetch = async (url, options) => {
    const body = JSON.parse(String(options?.body));
    calls.push({ url: String(url), body });
    assert.ok(String(url).endsWith('/rpc/senche_native_material_v1'));
    return Response.json({ id: 'sample', version: 3 });
  };
  const input = { id: 'sample', version: 2, name: '更新' };
  const result = await sharedMiniStage(
    { action: 'samples.update', args: [input, 'update-1'] },
    ctx, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: true, data: { id: 'sample', version: 3 } });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].body, {
    workspace,
    app_id: appId,
    identity_hash: hash(appId + ':' + openId),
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
    app_id: appId,
    identity_hash: hash(appId + ':' + openId),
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
    { action: 'samples.list', args: [{}] }, { ...ctx, appId: 'invalid' }, workspace, 'service-key', secret, request,
  );
  assert.deepEqual(result, { ok: false, status: 401, code: 'UNAUTHORIZED', message: '登录已失效，请重新登录' });
  assert.equal(calls, 0);
});

test('shared mini stage preserves gateway business errors and rejects bad arguments offline', async () => {
  const request: typeof fetch = async url => {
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


test('mini workbook preview keeps whole rows within the UTF-8 response budget', () => {
  type Row = Parameters<typeof basicExcelPreviewResult>[0][number];
  const rows = Array.from({ length: 50 }, (_, i) => ({
    rowNumber: i + 2,
    status: 'valid',
    errors: [],
    warnings: [],
    field_diffs: [{ field: 'remarks', before: '', after: '备注'.repeat(10_000) }],
  }) as Row);
  const full = basicExcelPreviewResult(rows, 'https://storage.invalid/receipt');
  const bounded = basicExcelPreviewResult(rows, full.receiptUrl, miniExcelPreviewBytes);
  assert.equal(full.rows.length, 50);
  assert.ok(bounded.rows.length > 0 && bounded.rows.length < 50);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded.rows)) <= miniExcelPreviewBytes);
  assert.equal(bounded.hasMore, true);
  assert.equal(bounded.receiptUrl, full.receiptUrl);
});
