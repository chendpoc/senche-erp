const test = require('node:test');
const assert = require('node:assert/strict');

test('snapshot counts live pieces separately from records and confirmed receipts', async () => {
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  const rows = [10, 5, 8].map((quantity, i) => ({
    id: String(i), categoryId: 'cat', status: 'stored', material: { quantity: 20 }, receivedQuantity: quantity + 1,
    stockByShelf: [{ shelfId: 'A', quantity }],
  }));
  let archivePermission = false;
  const archived = [{ id: 'archive', categoryId: 'cat', status: 'stored', archivedAt: '2026-12-18', material: { quantity: 4 }, receivedQuantity: 4, stockByShelf: [{ shelfId: 'A', quantity: 4 }] }];
  const server = {
    roleIds: () => ['super_admin'], currentUser: () => ({ id: 'admin' }),
    hasPerm: (code: string) => archivePermission && code === 'sample:record:delete', permissions: () => [],
    call: async (route: string) => {
      if (route.startsWith('samples/pool?')) return { rows: archived };
      if (route.startsWith('samples?')) return { rows };
      if (route === 'samples/0') return rows[0];
      if (route.startsWith('inbound/')) return { rows: [{ state: 'confirmed', quantity: 11 }] };
      if (route.includes('/categories/')) return { rows: [{ id: 'cat' }] };
      if (route.includes('/shelves/')) return { rows: [{ id: 'A' }, { id: 'B' }] };
      return { rows: [] };
    },
  };
  require.cache[path] = { id: path, filename: path, loaded: true, exports: server } as NodeModule;
  const api = require('../apps/miniprogram/services/warehouse-api.js');
  Object.assign(rows[1], { inventoryStatus: 'not_stocked', status: 'pending',
    receivedQuantity: 0, actualReceivedQuantity: 6, pendingInboundQuantity: 6, stockedQuantity: 0, stockByShelf: [] });
  const pending = await api.getSnapshot();
  assert.equal(pending.samples[1].statusLabel, '未入库');
  assert.equal(pending.samples[1].remainingQuantity, 14);
  assert.equal(pending.samples[1].pendingInboundQuantity, 6);
  assert.equal(pending.counts.stock, 18);
  assert.equal(pending.counts.notStocked, 1);
  Object.assign(rows[1], { inventoryStatus: 'stored', status: 'stored',
    pendingInboundQuantity: 1, stockedQuantity: 5, stockByShelf: [{ shelfId: 'A', quantity: 5 }] });
  const state = await api.getSnapshot();
  assert.equal(state.counts.stock, 23);
  assert.equal(state.counts.stockVisible, true);
  assert.equal(state.types[0].stockQuantity, 23);
  assert.equal(state.shelves[0].count, 3);
  assert.equal(state.shelves[0].stockQuantity, 23);
  assert.equal(state.shelves[1].stockQuantity, 0);
  Object.assign(rows[1], { currentStockQuantity: 5, stockByShelf: [] });
  const unshelved = await api.getSnapshot();
  assert.equal(unshelved.counts.stock, 23);
  assert.equal(unshelved.shelves[0].stockQuantity, 18);
  const { sample } = await api.getSample('0');
  assert.equal(sample.stockQuantity, 10);
  assert.equal(sample.stockQuantity, state.samples[0].stockQuantity);
  assert.equal(sample.remainingQuantity, 9);
  archivePermission = true;
  const withArchived = await api.getSnapshot();
  assert.equal(withArchived.counts.total, 3);
  assert.equal(withArchived.counts.stock, 27);
  assert.equal(withArchived.shelves[0].stockQuantity, 22);
  assert.equal(withArchived.archivedSamples[0].id, 'archive');
});
