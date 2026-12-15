import test from 'node:test';
import assert from 'node:assert/strict';
import { batchLabel, pendingReceipts, type Batch } from '../apps/web/src/admin/pending-receipts.ts';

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
