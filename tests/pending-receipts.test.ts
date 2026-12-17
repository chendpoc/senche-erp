import test from 'node:test';
import assert from 'node:assert/strict';
import { inboundBlocker, batchLabel, pendingReceipts, type Batch } from '../apps/web/src/admin/pending-receipts.ts';

const batch = (id: string, state: Batch['state']): Batch => ({
  id, state, sample_id: 'sample', received_at: '2026-12-10T05:00:00Z', version: 7, quantity: 4,
});

test('pending picker follows raw receipt cursors and retains authoritative versions', async () => {
  const first = Array.from({ length: 200 }, (_, i) => batch(String(i), 'confirmed'));
  const rows = await pendingReceipts('sample', async after => {
    if (after === undefined) return first;
    assert.equal(after, '199');
    return [
      batch('a', 'pending'), batch('b', 'late'), batch('c', 'quarantined'),
      batch('d', 'voided'), { ...batch('e', 'pending'), sample_id: 'other' },
    ];
  });
  assert.deepEqual(rows.map(row => [row.id, row.version]), [['a', 7], ['b', 7]]);
  assert.match(batchLabel(rows[1]), /补到 · 4 件/);
  await assert.rejects(pendingReceipts('sample', async () => first), /刷新/);
});

test('first inbound requires approval and each receipt requires its own latest passing inspection', () => {
  const passed = { revision: 1, outcome: 'passed' as const, actorId: 'one', recordedAt: '', reason: '' };
  const failed = { ...passed, revision: 2, outcome: 'failed' as const, reason: '破损' };
  const inspected = { inspections: [passed] };
  assert.match(inboundBlocker('draft', inspected, true), /提交/);
  assert.match(inboundBlocker('pending', inspected, false), /审核权/);
  assert.equal(inboundBlocker('pending', inspected, true), '');
  assert.equal(inboundBlocker('approved', inspected, false), '');
  assert.match(inboundBlocker('approved', {}, true), /质检/);
  assert.match(inboundBlocker('approved', { inspections: [passed, failed] }, true), /质检/);
  assert.equal(inboundBlocker('approved', { inspections: [failed, { ...passed, revision: 3 }] }, false), '');
});

test('batch labels distinguish a hidden inspection history, a new receipt, reinspection and closure', () => {
  const row = batch('a', 'pending');
  const failed = { revision: 1, outcome: 'failed' as const, actorId: 'one', recordedAt: '', reason: '破损' };
  assert.match(batchLabel(row), /^已收样/);
  assert.match(batchLabel({ ...row, inspections: [] }), /^待质检/);
  assert.match(batchLabel({ ...row, inspections: [failed] }), /^质检不合格/);
  assert.match(batchLabel({ ...row, inspections: [failed, { ...failed, revision: 2, outcome: 'passed' }] }), /^待入库/);
  assert.match(batchLabel({ ...row, state: 'voided', inspections: [failed, { ...failed, revision: 2, outcome: 'closed' }] }), /^已关单/);
  assert.match(batchLabel({ ...row, state: 'confirmed' }), /^已入库/);
});
