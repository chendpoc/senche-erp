const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const test = require('node:test');
const { emptyWarehouse } = require('../cloudfunctions/sencheWarehouse/handler');
const { createWarehouseApi, onsiteOperationId, onsitePhase, validateState } = require('../cloudfunctions/sencheWarehouse/warehouse');

const releaseId = 'a'.repeat(64);
const fields = { name: '测试杯', category: ['家居生活', '杯壶器皿'], spec: '350mL', supplier: '测试供应商',
  quantity: 3, deliveryMode: 'onsite', images: [] };

async function warehouse() {
  let state = emptyWarehouse('openid-test-only', '管理员').state;
  let saves = 0;
  const api = createWarehouseApi(() => state, (next) => { state = next; saves += 1; });
  const first = await api.saveSample(fields);
  const second = await api.saveSample({ ...fields, typeId: first.typeId });
  for (const sample of state.samples) sample.onsiteWorkflow = { releaseId, currentNodeId: 'waiting-receipt', revision: 1 };
  const secondAdmin = await api.addUser({ name: '第二位管理员', role: 'admin' });
  const buyer = await api.addUser({ name: '买手', role: 'buyer' });
  const raw = id => state.samples.find(sample => sample.id === id);
  const as = (id) => { state.userId = id; };
  return { api, first, second, secondAdmin, buyer, raw, as, state: () => state, saves: () => saves };
}

function action(sampleId, command, { expectedRevision = 1, requestId, values }) {
  const receipt = command === 'registerOnsiteReceipt';
  return { sampleId, command, releaseId, nodeId: receipt ? 'waiting-receipt' : 'waiting-stock', expectedRevision,
    nextNodeId: receipt ? 'waiting-stock' : 'complete', ...(receipt ? { reviewNodeId: 'review' } : {}),
    operationId: onsiteOperationId(sampleId, command), requestId,
    digest: createHash('sha256').update(JSON.stringify([command, expectedRevision, values])).digest('hex'), values };
}

const received = { receiptDecision: 'verified', receivedQuantity: 3 };
const stocked = { stockQuantity: 3, shelfId: 'shelf-a' };

test('two onsite receipts add zero units and only one confirmation stocks the selected batch', async () => {
  const { api, first, second, state, raw, secondAdmin, as, saves } = await warehouse();
  for (const sampleId of [first.id, second.id]) {
    const outcome = await api.applyOnsiteAction(action(sampleId, 'registerOnsiteReceipt', {
      requestId: `onsite-receipt-${sampleId}`, values: received,
    }));
    assert.equal(outcome.status, 'applied');
    assert.equal(outcome.phase, 'awaitingStock');
  }
  assert.equal(state().units.length, 0);
  assert.equal(state().receipts.length, 0);
  assert.equal((await api.getSnapshot()).shelves[0].count, 0);
  const submit = action(second.id, 'confirmOnsiteStock', {
    expectedRevision: 2, requestId: 'onsite-stock-original-001', values: stocked,
  });
  const result = await api.applyOnsiteAction(submit);
  assert.equal(result.status, 'applied');
  assert.equal(result.quantity, 3);
  assert.equal(raw(second.id).status, 'onsite');
  assert.equal(raw(second.id).onsiteWorkflow.currentNodeId, 'complete');
  assert.equal(onsitePhase(raw(first.id)), 'awaitingStock');
  const savesAfter = saves();
  assert.deepEqual(await api.getOnsiteActionResult(submit), { ...result, status: 'replayed' });
  assert.deepEqual(await api.applyOnsiteAction(submit), { ...result, status: 'replayed' });
  await assert.rejects(api.applyOnsiteAction({ ...submit, digest: 'b'.repeat(64) }), { onsiteCode: 'ONSITE_CONFLICT' });
  as(secondAdmin.id);
  const duplicate = await api.applyOnsiteAction({ ...submit, requestId: 'onsite-stock-duplicate-001' });
  assert.deepEqual(duplicate, { ...result, status: 'alreadyApplied' });
  assert.equal(saves(), savesAfter);
  const snapshot = await api.getSnapshot();
  assert.equal(snapshot.counts.stored, 1);
  assert.equal(snapshot.counts.stock, 3);
  assert.equal(snapshot.shelves[0].count, 1);
  assert.equal(snapshot.shelves[0].stockQuantity, 3);
  assert.equal(snapshot.tasks.some(task => task.sampleId === second.id), false);
  const view = await api.getSample(second.id);
  assert.equal(view.sample.onsiteWorkflow, undefined);
  assert.equal(view.sample.onsiteProgress.stockedQuantity, 3);
  assert.deepEqual(view.sample.onsiteProgress.history.map(record => [record.command, record.actor]),
    [['registerOnsiteReceipt', '管理员'], ['confirmOnsiteStock', '管理员']]);
  assert.equal(JSON.stringify(view).includes(submit.requestId), false);
  await api.disposeUnits(second.id, state().units.map(unit => unit.id), 'consumed', '售前留样归还');
  const consumed = await api.getSample(second.id);
  assert.equal(consumed.sample.onsiteProgress.stockedQuantity, 3);
  assert.equal(consumed.sample.onsiteProgress.currentStockQuantity, 0);
  assert.equal((await api.getSnapshot()).shelves[0].count, 1);
  await assert.rejects(api.maintainShelf({ operation: 'remove', id: 'shelf-a', previousName: 'A-01' }), /无法删除货架/);
  assert.equal((await api.applyOnsiteAction({ ...submit, requestId: 'onsite-stock-after-use-001' })).status, 'alreadyApplied');
  assert.equal(state().units.length, 3);
  assert.equal(validateState(state()), state());
});

test('quantity discrepancies and unknown receipts stay under review and never generate inventory', async () => {
  const { api, first, second, state, raw, saves } = await warehouse();
  const reasons = [
    [first.id, { receiptDecision: 'verified', receivedQuantity: 0 }, '实收与申报不符', 0],
    [second.id, { receiptDecision: 'unknown' }, '数量待核对', null],
  ];
  for (const [sampleId, values, reviewReason, quantity] of reasons) {
    const result = await api.applyOnsiteAction(action(sampleId, 'registerOnsiteReceipt', { requestId: `onsite-mismatch-${sampleId}`, values }));
    assert.equal(result.phase, 'needsReview');
    assert.equal(result.quantity, quantity);
    assert.equal((await api.getSample(sampleId)).sample.onsiteProgress.reviewReason, reviewReason);
    assert.equal(raw(sampleId).onsiteWorkflow.currentNodeId, 'review');
    const count = saves();
    await assert.rejects(api.applyOnsiteAction(action(sampleId, 'confirmOnsiteStock', {
      expectedRevision: 2, requestId: `onsite-unconfirmed-${sampleId}`, values: stocked,
    })), { onsiteCode: 'ONSITE_CONFLICT' });
    assert.equal(saves(), count);
  }
  assert.equal(state().units.length, 0);
  assert.deepEqual((await api.getSnapshot()).tasks.map(task => task.reason), ['待核对', '待核对']);
});

test('current membership, archives, edits and shelf availability are checked before mutation', async () => {
  const { api, first, second, as, buyer, raw, saves } = await warehouse();
  const request = action(first.id, 'registerOnsiteReceipt', { requestId: 'onsite-receipt-role-001', values: received });
  const before = saves();
  as(buyer.id);
  await assert.rejects(api.applyOnsiteAction(request), { onsiteCode: 'ONSITE_ACCESS' });
  assert.equal((await api.getSample(first.id)).sample.onsiteProgress, undefined);
  assert.equal(saves(), before);
  as('admin');
  await api.saveSample({ quantity: 4 }, first.id);
  assert.equal(raw(first.id).onsiteWorkflow.revision, 2);
  await assert.rejects(api.applyOnsiteAction(request), { onsiteCode: 'ONSITE_CONFLICT' });
  await api.applyOnsiteAction(action(first.id, 'registerOnsiteReceipt', {
    requestId: 'onsite-receipt-updated-01', expectedRevision: 2,
    values: { receiptDecision: 'verified', receivedQuantity: 4 },
  }));
  await assert.rejects(api.saveSample({ quantity: 1 }, first.id), { onsiteCode: 'ONSITE_CONFLICT' });
  const removed = await api.maintainShelf({ operation: 'remove', id: 'shelf-a', previousName: 'A-01' });
  assert.equal(removed.id, 'shelf-a');
  const afterRemove = saves();
  await assert.rejects(api.applyOnsiteAction(action(first.id, 'confirmOnsiteStock', {
    requestId: 'onsite-stock-noshelf-001', expectedRevision: 3, values: { ...stocked, stockQuantity: 4 },
  })), { onsiteCode: 'ONSITE_INVALID' });
  assert.equal(saves(), afterRemove);
  await api.deleteSample(second.id);
  const afterArchive = saves();
  await assert.rejects(api.applyOnsiteAction(action(second.id, 'registerOnsiteReceipt', {
    requestId: 'onsite-receipt-archive-01', values: received,
  })), { onsiteCode: 'ONSITE_ACCESS' });
  assert.equal(saves(), afterArchive);
});
