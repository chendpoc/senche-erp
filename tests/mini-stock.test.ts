const test = require('node:test');
const assert = require('node:assert/strict');

test('snapshot counts live pieces separately from records and confirmed receipts', async () => {
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  const rows = [10, 5, 8].map((quantity, i) => ({
    id: String(i), categoryId: 'cat', status: 'stored', material: { quantity: 20 }, receivedQuantity: quantity + 1,
    stockByShelf: [{ shelfId: 'A', quantity }],
  }));
  const server = {
    roleIds: () => ['super_admin'], currentUser: () => ({ id: 'admin' }),
    hasPerm: () => false, permissions: () => [],
    call: async (route: string) => {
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
  const state = await api.getSnapshot();
  assert.equal(state.counts.stock, 23);
  assert.equal(state.counts.stockVisible, true);
  assert.equal(state.types[0].stockQuantity, 23);
  assert.equal(state.shelves[0].count, 3);
  assert.equal(state.shelves[0].stockQuantity, 23);
  assert.equal(state.shelves[1].stockQuantity, 0);
  const { sample } = await api.getSample('0');
  assert.equal(sample.stockQuantity, 10);
  assert.equal(sample.stockQuantity, state.samples[0].stockQuantity);
  assert.equal(sample.remainingQuantity, 9);
});
