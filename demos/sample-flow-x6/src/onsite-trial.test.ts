import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDefaultOnsiteRelease } from '../../../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';
import { onsiteTrialShelves, trialOnsiteAction } from './onsite-trial.ts';

test('onsite trial uses the current release and shows receipt or review with no stock change', () => {
  const release = createDefaultOnsiteRelease();
  release.nodes.find(node => node.phase === 'awaitingStock')!.title = '现场已核收，待上架';
  const before = structuredClone(release);
  const actionId = 'register-receipt';
  assert.deepEqual(trialOnsiteAction(release, actionId, 'admin', 3, { receiptDecision: 'verified', receivedQuantity: '3' }), {
    nextNodeId: 'awaiting-stock', nextLabel: '现场已核收，待上架', effect: '登记实收 3 件，库存增加 0 件。',
  });
  assert.deepEqual(trialOnsiteAction(release, actionId, 'admin', 3, { receiptDecision: 'verified', receivedQuantity: '2' }), {
    nextNodeId: 'needs-review', nextLabel: '待核对', effect: '登记实收 2 件并标记待核对，库存增加 0 件。',
  });
  assert.equal(trialOnsiteAction(release, actionId, 'admin', 3, { receiptDecision: 'unknown' }).nextNodeId, 'needs-review');
  assert.deepEqual(release, before);
});

test('onsite trial rejects a buyer, invalid shelf, and partial stock and shows the effect of a verified confirmation', () => {
  const release = createDefaultOnsiteRelease();
  const input = { stockQuantity: '3', shelfId: onsiteTrialShelves[0].value };
  const actionId = 'confirm-stock';
  assert.throws(() => trialOnsiteAction(release, actionId, 'buyer', 3, input), /不能提交/);
  assert.throws(() => trialOnsiteAction(release, actionId, 'admin', 3, { ...input, shelfId: 'invalid' }), /有效选项/);
  assert.throws(() => trialOnsiteAction(release, actionId, 'admin', 3, { ...input, stockQuantity: '2' }), /等于整批/);
  assert.deepEqual(trialOnsiteAction(release, actionId, 'admin', 3, input), {
    nextNodeId: 'stocked', nextLabel: '已入库', effect: '确认一次整批入库，库存增加 3 件。',
  });
});
