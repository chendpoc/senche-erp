import assert from 'node:assert/strict';
import { test } from 'node:test';
import { actors, demoSamples } from './sample.ts';
import { bomAmount, confirmationValues, costs, productPhase, readModule, recordDecision, reviseModule,
  saveConfirmation, submitModule, type ModuleValues } from './product.ts';
import { flowNodes } from './flow.ts';

const [admin, quality, buyer, designer, otherBuyer] = actors;
const pending = demoSamples[1];
const retain = () => recordDecision(pending, admin, 'retained', '留档');
const baseRows: ModuleValues['costing'] = {
  notes: '',
  rows: [{
    id: 'cost', variant: '350 mL', labor: '3.15', overhead: '0.40',
    bom: [{ id: 'mat', material: '硅胶', unit: 'kg', usage: '1.25', price: '8.60' }],
  }],
};

function fields(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

test('pending product decision exposes three branches and confirmation starts order preparation', () => {
  assert.equal(productPhase(demoSamples[0]), 'reviewing');
  assert.equal(productPhase(pending), 'pending');
  assert.throws(() => recordDecision(demoSamples[0], admin, 'retained', ''), /状态/);
  assert.throws(() => recordDecision(pending, otherBuyer, 'retained', ''), /角色/);
  assert.throws(() => recordDecision(pending, admin, 'eliminated', ' '), /原因/);
  for (const branch of ['retained', 'confirmed', 'eliminated'] as const) {
    assert.equal(productPhase(recordDecision(pending, admin, branch, '基于初审')), branch);
  }
  const retained = retain();
  assert.throws(() => recordDecision(retained, admin, 'retained', '重复'), /状态/);
  for (const outcome of ['confirmed', 'eliminated'] as const) {
    const result = recordDecision(retained, admin, outcome, '二次决策');
    assert.deepEqual(result.product!.decisions.map((event) => event.outcome), ['retained', outcome]);
    assert.equal(result.receipt, pending.receipt);
    assert.equal(flowNodes(result).retained.tone, 'done');
    assert.equal(flowNodes(result)[outcome].tone, outcome === 'confirmed' ? 'done' : 'active');
    assert.equal(flowNodes(result).orderPrepare.tone, outcome === 'confirmed' ? 'active' : 'waiting');
    assert.throws(() => recordDecision(result, admin, 'confirmed', '重复'), /状态/);
  }
});

test('module drafts, locked revisions and permissions are independent', () => {
  const retained = retain();
  assert.throws(() => submitModule(retained, quality, 'costing', baseRows, true), /角色/);
  assert.throws(() => submitModule(retained, admin, 'costing', { rows: [], notes: '' }, true), /补全/);
  const draft = submitModule(retained, admin, 'costing', baseRows, false);
  assert.deepEqual(readModule(draft, 'costing').draft, baseRows);
  const locked = submitModule(draft, admin, 'costing', baseRows, true);
  assert.equal(readModule(locked, 'costing').draft, undefined);
  assert.throws(() => submitModule(locked, admin, 'costing', baseRows, true), /已锁定/);
  const revised = reviseModule(locked, admin, 'costing');
  const changed = readModule(revised, 'costing').draft!;
  changed.rows[0].bom[0].price = '9.00';
  const withTests = submitModule(revised, quality, 'testing', {
    rows: [{ id: 'test', scope: '食品接触安全', standard: '生产标准', price: '320' }], notes: '',
  }, true);
  const finalized = submitModule(withTests, admin, 'costing', changed, true);
  assert.deepEqual(readModule(finalized, 'costing').revisions.map((event) => event.value.rows[0].bom[0].price), ['8.60', '9.00']);
  assert.equal(readModule(finalized, 'testing').revisions[0].actor, quality.id);
});

test('BOM costs use quantity and integer-cent rounding', () => {
  assert.deepEqual(costs(baseRows.rows[0]), { material: 1075, total: 1430 });
  assert.equal(bomAmount({ ...baseRows.rows[0].bom[0], usage: '0.500', price: '0.01' }), 1);
  assert.equal(bomAmount({ ...baseRows.rows[0].bom[0], usage: '0.0001' }), null);
  assert.equal(bomAmount({ ...baseRows.rows[0].bom[0], price: '-2' }), null);
});

test('design asset references and metadata remain independently readable by version', () => {
  const first = { drawings: [{ id: 'file-one', name: 'V1.png', note: '初稿' }], notes: '首版' };
  const second = { drawings: [{ id: 'file-two', name: 'V2.png', note: '新版' }], notes: '修订' };
  const v1 = submitModule(retain(), designer, 'design', first, true);
  const v2 = submitModule(reviseModule(v1, designer, 'design'), designer, 'design', second, true);
  const confirmed = recordDecision(v2, admin, 'confirmed', '');
  assert.deepEqual(readModule(confirmed, 'design').revisions.map((event) => event.value), [first, second]);
  assert.throws(() => reviseModule(confirmed, designer, 'design'), /状态/);
});

test('confirmation groups save independently, with buyer ownership and unchanged receipt', () => {
  let sample = recordDecision(retain(), admin, 'confirmed', '');
  assert.equal(confirmationValues(sample, 'logistics').tracking, pending.receipt!.tracking);
  assert.throws(() => saveConfirmation(sample, admin, 'basic', fields()), /商品名称/);
  assert.throws(() => saveConfirmation(sample, buyer, 'buyer', fields({ recommendation: '小批试销' })), /角色/);
  assert.throws(() => saveConfirmation(sample, admin, 'buyer', fields({ recommendation: '小批试销' })), /角色/);
  sample = saveConfirmation(sample, admin, 'basic', fields({ ...confirmationValues(sample, 'basic'), sku: 'SKU-001' }));
  sample = saveConfirmation(sample, admin, 'logistics', fields({ carrier: '德邦', tracking: 'DB100' }));
  sample = saveConfirmation(sample, admin, 'warehouse', fields({ warehouse: '总仓' }));
  sample = saveConfirmation(sample, admin, 'sales', fields({ leadTime: '20 天', moq: '1000', channel: '直营' }));
  sample = saveConfirmation(sample, otherBuyer, 'buyer', fields({ recommendation: '小批试销' }));
  assert.equal(Object.keys(sample.product!.confirmation!).length, 5);
  assert.equal(confirmationValues(sample, 'logistics').tracking, 'DB100');
  assert.equal(sample.receipt!.tracking, pending.receipt!.tracking);
  assert.deepEqual(confirmationValues(sample, 'basic').sku, 'SKU-001');
});
