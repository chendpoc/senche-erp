import test from 'node:test';
import assert from 'node:assert/strict';
import { inboundBlocker, batchLabel, pendingReceipts, type Batch } from '../apps/web/src/admin/pending-receipts.ts';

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

test('first inbound requires approval and each receipt requires its own latest passing inspection', () => {
  const passed = { revision: 1, outcome: 'passed' as const, actorId: 'one', recordedAt: '', reason: '' };
  const failed = { ...passed, revision: 2, outcome: 'failed' as const, reason: '破损' };
  const inspected = { inspections: [passed] };
  assert.match(inboundBlocker('draft', inspected, true), /核对/);
  assert.match(inboundBlocker('pending', inspected, false), /审核权/);
  assert.equal(inboundBlocker('pending', inspected, true), '');
  assert.equal(inboundBlocker('approved', inspected, false), '');
  assert.match(inboundBlocker('approved', {}, true), /质检/);
  assert.match(inboundBlocker('approved', { inspections: [passed, failed] }, true), /质检/);
  assert.equal(inboundBlocker('approved', { inspections: [failed, { ...passed, revision: 3 }] }, false), '');
});

test('batch labels distinguish a hidden inspection history, a new receipt, reinspection and closure', () => {
  const row = batch('a', 'pending');
  const failed = { revision: 1, outcome: 'failed' as const, actorId: 'one', recordedAt: '', reason: '破损' };
  assert.match(batchLabel(row), /^已收样/);
  assert.match(batchLabel({ ...row, inspections: [] }), /^待质检/);
  assert.match(batchLabel({ ...row, inspections: [failed] }), /^质检不合格/);
  assert.match(batchLabel({ ...row, inspections: [failed, { ...failed, revision: 2, outcome: 'passed' }] }), /^待入库/);
  assert.match(batchLabel({ ...row, state: 'voided', inspections: [failed, { ...failed, revision: 2, outcome: 'closed' }] }), /^已关单/);
  assert.match(batchLabel({ ...row, state: 'confirmed' }), /^已入库/);
});

import { intakeRows, type IntakeProgress } from '../packages/constants/src/sample-status.ts';

test('入库前准备按表单、批次和权限给出下一步，关单不会成为入库操作', () => {
  const p: IntakeProgress = {
    label:'待完善资料', ready:false, edit:true, receive:true, confirm:true,
    categoryRequired:true, missing:['产品图片'], waitingForOthers:true,
    forms:[{title:'包装',required:true,done:false,nodeKey:'N2_WAREHOUSE_IN',taskId:'t',formVersionId:'f'}],
    batches:[{id:'one',quantity:1,outcome:'failed'},{id:'two',quantity:2,outcome:'passed'}],
  };
  const rows = intakeRows(p,'pending');
  assert.equal(rows.find(r=>r.action==='edit')?.status,'缺少产品图片');
  assert.equal(rows[0].button,'编辑样品');
  assert.doesNotMatch(JSON.stringify(rows),/送审|提交审核/);
  assert.equal(intakeRows({...p,categoryRequired:false},'pending')[0].action,'edit');
  assert.equal(rows.find(r=>r.action==='form')?.form?.taskId,'t');
  assert.equal(rows.find(r=>r.batchId==='one')?.button,'复检或关单');
  assert.ok(!rows.some(r=>r.action==='confirm'));
  const ready={...p,ready:true,waitingForOthers:false,missing:[],forms:[]};
  assert.equal(intakeRows(ready,'pending').find(r=>r.action==='confirm')?.batchId,'two');
  assert.equal(intakeRows(ready,'approved').find(r=>r.action==='confirm')?.button,'去入库');
  assert.ok(!intakeRows({...ready,confirm:false,receive:false},'pending').some(r=>r.action));
});
