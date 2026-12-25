const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../apps/miniprogram/services/warehouse-api');
const todoApi = require('../apps/miniprogram/services/todo-api');

test('todo overview combines real receipt batches and every workflow page', async t => {
  const receive = {
    id: 'receive', name: '待收样品', code: 'R-1', status: 'pending', quantity: 10,
    remainingQuantity: 4, pendingInboundQuantity: 0,
  };
  const inbound = {
    id: 'inbound', name: '待入库样品', code: 'I-1', status: 'stored', quantity: 20,
    remainingQuantity: 0, pendingInboundQuantity: 3,
  };
  t.mock.method(api, 'getSnapshot', async () => ({
    user: { id: 'member', canReceive: true, canConfirm: true },
    samples: [receive, inbound],
    receiptTotalsReady: true,
  }));
  const detailReads: string[] = [];
  t.mock.method(api, 'getSample', async id => {
    detailReads.push(id);
    return {
      sample: inbound,
      receipts: [
        { id: 'receipt-pending', state: 'pending', quantity: 3 },
        { id: 'receipt-confirmed', state: 'confirmed', quantity: 8 },
      ],
    };
  });
  const pages: number[] = [];
  t.mock.method(api, 'flowRequest', async (action, query) => {
    assert.equal(action, 'workflow.listTasks');
    pages.push(query.page);
    return {
      rows: query.page === 1 ? [
        { id: 'task-1', sampleId: 's1', sampleName: '样品一', sampleCode: 'S-1', nodeKey: 'N1', title: '提交资料', bucket: 'submit', expectedVersion: 2 },
        { id: 'task-2', sampleId: 's2', sampleName: '样品二', sampleCode: 'S-2', nodeKey: 'N2', title: '审核资料', bucket: 'approve', expectedVersion: 4 },
      ] : [
        { id: 'task-3', sampleId: 's3', sampleName: '样品三', sampleCode: 'S-3', nodeKey: 'N3', title: '补充资料', bucket: 'rework', expectedVersion: 1 },
      ],
      hasMore: query.page === 1,
    };
  });

  const result = await todoApi.getTodoOverview();
  assert.deepEqual(pages, [1, 2]);
  assert.deepEqual(detailReads, ['inbound']);
  assert.equal(result.receive.rows[0].sampleId, 'receive');
  assert.equal(result.receive.rows[0].quantity, 10);
  assert.deepEqual(result.inbound.rows.map(row => row.receiptBatchId), ['receipt-pending']);
  assert.equal(result.inbound.rows[0].quantity, 3);
  assert.deepEqual(result.workflow.rows.map(row => row.taskId), ['task-1', 'task-2', 'task-3']);
  assert.equal(result.workflow.rows[0].expectedVersion, 2);
  assert.equal(result.badgeTotal, 5);
});

test('todo overview rejects partial results and marks unsupported histories explicitly', async t => {
  t.mock.method(api, 'getSnapshot', async () => ({
    user: { id: 'member', canReceive: false, canConfirm: false },
    samples: [], receiptTotalsReady: true,
  }));
  t.mock.method(api, 'flowRequest', async () => { throw new Error('offline'); });
  await assert.rejects(todoApi.getTodoOverview(), /offline/);

  const query = { page: 2, pageSize: 25 };
  for (const method of ['listDoneTodos', 'listGeneralTodos']) {
    const result = await todoApi[method](query);
    assert.deepEqual(result, {
      rows: [], total: 0, hasMore: false, availability: 'unsupported', ...query,
    });
  }
});

test('workflow todo reads preserve task routing fields', async t => {
  t.mock.method(api, 'flowRequest', async (_action, query) => {
    assert.deepEqual(query, { page: 3, pageSize: 25, bucket: 'approve' });
    return {
      rows: [{ id: 'task', sampleId: 'sample', sampleName: '样品', sampleCode: 'S', nodeKey: 'N', title: '审批', bucket: 'approve', expectedVersion: 7 }],
      hasMore: false,
    };
  });
  const result = await todoApi.listWorkflowTodos({ page: 3, pageSize: 25, bucket: 'approve' });
  assert.equal(result.availability, 'ready');
  assert.equal(result.total, null);
  assert.deepEqual(result.rows[0], {
    id: 'workflow:task', kind: 'workflow', sampleId: 'sample', sampleName: '样品', sampleCode: 'S',
    title: '审批', quantity: null, expectedQuantity: null, receiptBatchId: null, nodeKey: 'N',
    taskId: 'task', formVersionId: '', expectedVersion: 7, bucket: 'approve',
  });
});
