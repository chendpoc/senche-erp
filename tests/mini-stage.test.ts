import assert from 'node:assert/strict';
import test from 'node:test';
import type { TransactionContext } from '../packages/database/src/database.ts';
import {
  dispatchMiniStage,
  miniStageArgs,
  supportsMiniStage,
} from '../packages/database/src/stage.ts';
import { writeFingerprint } from '../packages/database/src/stage-write.ts';

const actor = { userId: 'admin', clientScope: 'miniprogram' as const };

test('mini stage only accepts the explicitly mapped operations and argument shapes', () => {
  for (const action of [
    'samples.list', 'samples.pool', 'samples.detail', 'samples.create', 'samples.update', 'samples.archive', 'samples.reassign',
    'inbound.inspect', 'inbound.assignShelf', 'inbound.submitReview',
    'inbound.batches', 'inbound.receipts', 'inbound.confirm', 'inbound.claim',
    'master.categories.lookup', 'master.categories.get', 'master.categories.create', 'master.categories.update', 'master.categories.delete',
    'master.shelves.lookup', 'master.shelves.get', 'master.shelves.create', 'master.shelves.update', 'master.shelves.delete',
    'master.suppliers.lookup', 'qrcode.resolve', 'audit.list', 'operations.result',
    'rbac.users.list', 'rbac.users.create', 'rbac.users.update', 'excel.ledger', 'excel.ledgerWorkbook',
  ]) assert.equal(supportsMiniStage(action), true, action);
  for (const action of ['samples.quick', 'rbac.users.delete', 'auth.exchange', 'getSnapshot'])
    assert.equal(supportsMiniStage(action), false, action);
  assert.deepEqual(miniStageArgs('samples.list', [{ pageSize: 200 }]), { input: { pageSize: 200 }, key: undefined });
  assert.deepEqual(miniStageArgs('samples.create', [{ name: '样品' }, 'create-1']), { input: { name: '样品' }, key: 'create-1' });
  assert.throws(() => miniStageArgs('samples.list', []), { code: 'INVALID_ARGUMENT', status: 400 });
  assert.throws(() => miniStageArgs('samples.create', [{ name: '样品' }]), { code: 'INVALID_ARGUMENT', status: 400 });
});

test('mini stage read and write use the REST database function and fingerprint contract', async () => {
  const queries: { text: string; values: unknown[] }[] = [];
  const tx = {
    query: async (text: string, values: unknown[]) => {
      queries.push({ text, values });
      return { rows: [{ data: { ok: true } }] };
    },
  } as unknown as TransactionContext;
  const secret = 'mini-stage-secret'.repeat(3);
  assert.deepEqual(await dispatchMiniStage(tx, actor, 'samples.list', { pageSize: 200 }, undefined, secret), { ok: true });
  assert.deepEqual(queries[0].values, ['admin', 'miniprogram', 'samples.list', { pageSize: 200 }, null, null]);
  assert.match(queries[0].text, /stage_material_v1\(\(SELECT workspace_id FROM gateway_workspace WHERE singleton\)/);
  const input = { name: '样品', material: { quantity: 1 } };
  await dispatchMiniStage(tx, actor, 'samples.create', input, 'create-1', secret);
  assert.deepEqual(queries[1].values, [
    'admin', 'miniprogram', 'samples.create', input, 'create-1', writeFingerprint(input, secret),
  ]);
  await assert.rejects(dispatchMiniStage(tx, actor, 'samples.create', input, '', secret), {
    code: 'INVALID_IDEMPOTENCY_KEY', status: 400,
  });
});

test('mini stage preserves database business errors', async () => {
  const tx = {
    query: async () => {
      throw Object.assign(new Error('FORBIDDEN'), { code: 'P0001' });
    },
  } as unknown as TransactionContext;
  await assert.rejects(dispatchMiniStage(tx, actor, 'samples.list', {}, undefined, 'secret'), {
    code: 'FORBIDDEN', status: 403,
  });
});
