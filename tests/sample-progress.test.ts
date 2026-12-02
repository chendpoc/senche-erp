const test = require('node:test');
const assert = require('node:assert/strict');
const { sampleProgress } = require('../services/page-utils');

test('warehouse progress counts physical receipts and renders no unpublished nodes', () => {
  const closed = sampleProgress({ status: 'stored', settled: true, receivedQuantity: 0 });
  assert.equal(closed.warehouse[1].title, '核收结清');
  assert.equal(closed.warehouse[1].label, '未入库');
  assert.equal(closed.current.length, 0);
  assert.deepEqual(closed.business, []);
  const partial = sampleProgress({ status: 'transit', receivedQuantity: 2, quantity: 4, settled: false });
  assert.equal(partial.current[0].label, '部分入库');
});

test('onsite samples await administrator receipt in the warehouse timeline', () => {
  const progress = sampleProgress({ status: 'onsite', deliveryMode: 'onsite', receivedQuantity: 0, settled: false });
  assert.equal(progress.warehouse[1].label, '待管理员收样');
  assert.deepEqual(progress.current.map(node => node.id), ['receipt']);
  assert.deepEqual(progress.business, []);
});

test('published nodes preserve parallel and branch state without synthesizing completed nodes', () => {
  const projection = {
    nodes: [
      { id: 'end', title: '结案', kind: 'end', status: 'waiting' },
      { id: 'child', title: '品控', kind: 'lane', status: 'active', parentId: 'group' },
      { id: 'group', title: '审核', kind: 'group', status: 'active' },
      { id: 'start', title: '登记', kind: 'start', status: 'done' },
    ],
    transitions: [
      { from: 'start', to: 'group', taken: true },
      { from: 'group', to: 'end', taken: false },
      { from: 'group', to: 'start', taken: false, rework: true },
    ],
  };
  const result = sampleProgress({ status: 'transit', receivedQuantity: 0 }, projection);
  assert.deepEqual(result.business.map(node => node.id), ['start', 'group', 'end']);
  assert.deepEqual(result.current.map(node => node.id), ['receipt', 'group']);
  assert.equal(result.business[1].children[0].state, 'active');
  assert.equal(result.business[1].routes[1].rework, true);
  assert.equal(result.business[2].state, 'waiting');
  assert.equal(result.reference, false);
});
