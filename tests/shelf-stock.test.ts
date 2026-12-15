const test = require('node:test');
const assert = require('node:assert/strict');
const { shelfStock } = require('../apps/miniprogram/services/shelf-stock.ts');

test('shelf results use visible current quantities, not last receipt location', () => {
  const sample = { shelfId: 'B', units: [], stockByShelf: [
    { shelfId: 'A', quantity: 4 }, { shelfId: 'B', quantity: 2 }, { shelfId: 'C', quantity: 0 },
  ] };
  assert.equal(shelfStock(sample, 'A')[0].quantity, 4);
  assert.deepEqual(shelfStock(sample).map(row => row.shelfId), ['A', 'B']);
  assert.deepEqual(shelfStock(sample, 'C'), []);
  assert.deepEqual(shelfStock(sample, 'D'), []);
  const units = [{ status: 'stored', shelfId: 'A' }, { status: 'scrapped', shelfId: 'A' }];
  assert.equal(shelfStock({ units }, 'A').length, 1);
  assert.deepEqual(shelfStock({ stockByShelf: [], units }, 'A'), []);
});
