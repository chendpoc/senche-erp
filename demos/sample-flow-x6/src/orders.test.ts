import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flowNodes, orderingStep } from './flow.ts';
import { advanceOrder, orderReady, orderTotal, saveOrderRecord } from './orders.ts';
import { saveConfirmation } from './product.ts';
import { actors, demoSamples } from './sample.ts';

const [admin, , buyer, , otherBuyer, reviewer] = actors;
const partial = demoSamples.find(sample => sample.id === 'SP-2042')!;

function fields(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

function eligibleSample() {
  const logistics = saveConfirmation(partial, admin, 'logistics', fields({ carrier: '示例快递' }));
  return saveConfirmation(logistics, buyer, 'buyer', fields({ recommendation: '适合首批订货' }));
}

function orderFields(quantity = '500') {
  return fields({ factory: '示例工厂', quantity, unitPrice: '28.35', currency: 'CNY',
    delivery: '2026-12-20', contract: 'https://example.com/contract/1' });
}

test('all five confirmed submissions are required and valid order fields cannot be bypassed', () => {
  assert.equal(orderReady(partial), false);
  assert.match(flowNodes(partial).orderPrepare.status, /3\/5/);
  assert.throws(() => saveOrderRecord(partial, admin, orderFields(), true), /详细信息/);
  const eligible = eligibleSample();
  assert.equal(orderReady(eligible), true);
  assert.equal(flowNodes(eligible).orderDraft.status, '可订货');
  assert.throws(() => saveOrderRecord(eligible, otherBuyer, orderFields(), true), /角色/);
  const broken = orderFields();
  broken.set('contract', 'javascript:alert(1)');
  assert.throws(() => saveOrderRecord(eligible, buyer, broken, true), /合同链接/);
  assert.equal(orderTotal({ quantity: '500', unitPrice: '28.35' }), 1417500);
  assert.equal(orderTotal({ quantity: '0', unitPrice: '12.80' }), null);
});

test('a returned record can be resubmitted and one sample order keeps separately audited orders', () => {
  const eligible = eligibleSample();
  const first = saveOrderRecord(eligible, admin, orderFields(), true);
  const recordId = first.order!.records[0].id;
  assert.throws(() => advanceOrder(first, admin, recordId, 'approve'), /审核专员/);
  assert.throws(() => advanceOrder(first, reviewer, recordId, 'return'), /退回原因/);
  assert.throws(() => advanceOrder(first, buyer, recordId, 'place'), /已审核/);
  const returned = advanceOrder(first, reviewer, recordId, 'return', '复核本次数量');
  const resubmitted = saveOrderRecord(returned, buyer, orderFields('520'), true, recordId);
  const approved = advanceOrder(resubmitted, reviewer, recordId, 'approve');
  assert.equal(flowNodes(approved).orderDraft.status, '订货中');
  assert.equal(approved.order!.records[0].notices[0].recipient, buyer.name);
  assert.throws(() => advanceOrder(approved, admin, recordId, 'place'), /责任买手/);
  const placed = advanceOrder(approved, buyer, recordId, 'place');
  assert.equal(flowNodes(placed).orderDraft.status, '已下单');
  assert.throws(() => advanceOrder(placed, buyer, recordId, 'place'), /已审核/);
  const added = saveOrderRecord(placed, buyer, orderFields('200'), true);
  assert.equal(added.order!.id, first.order!.id);
  assert.deepEqual(added.order!.records.map(record => record.stage), ['placed', 'pending']);
  assert.deepEqual(added.order!.records[0].events.filter(event => event.values).map(event => event.values!.quantity), ['500', '520']);
  assert.equal(added.order!.records[0].notices.length, 3);
  assert.equal(flowNodes(added).orderDraft.status, '订货中');
  assert.equal(flowNodes(added).orderDraft.tone, 'active');
  assert.equal(orderingStep(added), orderingStep(placed));
});
