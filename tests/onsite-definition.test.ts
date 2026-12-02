import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDefaultOnsiteRelease, onsiteFormForShelves, parseOnsiteActionValues, parseOnsiteRelease,
} from '../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';
import { chooseRoute, validatePublished } from '../cloudfunctions/sencheWarehouse/workflow/definition.ts';
import { seedDraft } from '../demos/workflow-editor/src/model.ts';

test('现场办理按动作固定表单，同一起止节点可以有不同的业务按钮', () => {
  const release = createDefaultOnsiteRelease();
  const receipt = release.actions[0];
  const alternate = {
    ...receipt, id: 'receipt-alt', title: '现场复核',
    form: { ...receipt.form, id: 'receipt-alt-form', title: '现场复核表' },
  };
  release.actions.push(alternate);
  const normalized = parseOnsiteRelease(JSON.parse(JSON.stringify(release)));
  assert.equal(normalized.initialNodeId, receipt.fromNodeId);
  assert.equal(normalized.actions[2].nextNodeId, normalized.actions[0].nextNodeId);
  assert.notEqual(normalized.actions[2].form.id, normalized.actions[0].form.id);
});

test('现场发布拒绝重号、越权、跳过收样和未完成的业务链路', () => {
  const release = createDefaultOnsiteRelease();
  const [receipt, stock] = release.actions;
  assert.throws(() => parseOnsiteRelease({ ...release, actions: [...release.actions, receipt] }), /标识重复/);
  assert.throws(() => parseOnsiteRelease({ ...release, actions: [{ ...receipt, roles: ['buyer'] }, stock] }), /仅管理员/);
  assert.throws(() => parseOnsiteRelease({ ...release, actions: [{ ...receipt, nextNodeId: stock.nextNodeId }, stock] }), /起始或完成节点/);
  assert.throws(() => parseOnsiteRelease({ ...release, actions: [{ ...receipt, reviewNodeId: stock.nextNodeId }, stock] }), /待核对节点/);
  assert.throws(() => parseOnsiteRelease({ ...release, actions: [receipt, { ...receipt, id: 'extra-receipt' }] }), /缺少可办理动作/);
  const amount = stock.form.fields.find(field => field.key === 'stockQuantity')!;
  assert.throws(() => parseOnsiteRelease({
    ...release, actions: [receipt, { ...stock, form: { ...stock.form, fields: [{ ...amount, type: 'text' }] } }],
  }), /必填数字字段/);
});

test('实收与入库输入以服务端表单和有效货位校验', () => {
  const { actions: [receipt, stock] } = createDefaultOnsiteRelease();
  const shelves = [{ value: 'shelf-a', label: 'A1' }];
  assert.deepEqual(parseOnsiteActionValues(receipt, { receiptDecision: 'verified', receivedQuantity: '3' }), {
    receiptDecision: 'verified', receivedQuantity: 3,
  });
  assert.deepEqual(parseOnsiteActionValues(receipt, { receiptDecision: 'partial', receivedQuantity: 0 }), {
    receiptDecision: 'partial', receivedQuantity: 0,
  });
  assert.deepEqual(parseOnsiteActionValues(receipt, { receiptDecision: 'partial' }), { receiptDecision: 'partial' });
  assert.deepEqual(parseOnsiteActionValues(receipt, { receiptDecision: 'unknown', note: '袋未拆封' }), {
    receiptDecision: 'unknown', note: '袋未拆封',
  });
  assert.throws(() => parseOnsiteActionValues(receipt, { receiptDecision: 'verified' }), /请填写已核对/);
  assert.throws(() => parseOnsiteActionValues(receipt, { receiptDecision: 'unknown', receivedQuantity: 3 }), /未知时请留空/);
  assert.throws(() => parseOnsiteActionValues(receipt, { receiptDecision: 'verified', receivedQuantity: 3.5 }), /整件/);
  assert.throws(() => parseOnsiteActionValues(receipt, { receiptDecision: 'verified', receivedQuantity: 3, creator: 'admin' }), /未支持/);
  assert.deepEqual(onsiteFormForShelves(stock, shelves).fields.find(field => field.key === 'shelfId'),
    { ...stock.form.fields.find(field => field.key === 'shelfId'), options: shelves });
  assert.deepEqual(parseOnsiteActionValues(stock, { stockQuantity: 3, shelfId: 'shelf-a' }, shelves), {
    stockQuantity: 3, shelfId: 'shelf-a',
  });
  assert.throws(() => parseOnsiteActionValues(stock, { stockQuantity: 3, shelfId: 'warehouse-shelves' }, shelves), /有效选项/);
});

test('新发布拒绝含歧义的旧流程，已绑定定义保留原分支顺序', () => {
  const draft = seedDraft();
  draft.transitions.push({
    id: 'manual-keep', from: 'meeting', to: 'keep', port: 'top', title: '留样按钮',
    condition: { fieldId: 'action', operator: 'equals', value: 'manual-keep' },
  });
  assert.throws(() => validatePublished(draft), /每条出口/);
  assert.equal(chooseRoute(draft, 'meeting', { action: 'manual-keep', decision: 'go' })?.to, 'work');
  assert.equal(chooseRoute(draft, 'meeting', { action: 'manual-keep' })?.to, 'keep');

  const duplicate = seedDraft();
  const approve = duplicate.transitions.find(edge => edge.id === 'approve')!;
  approve.condition!.value = 'revise';
  assert.throws(() => validatePublished(duplicate), /不能留空或重复/);
  assert.equal(chooseRoute(duplicate, 'review', { action: 'revise' })?.id, 'rework');
  approve.condition!.value = '';
  assert.throws(() => validatePublished(duplicate), /不能留空或重复/);
  assert.equal(chooseRoute(duplicate, 'review', { action: '' }), undefined);
});

test('旧流程发布拒绝可绕过并行组的退回路径', () => {
  const draft = seedDraft();
  draft.transitions.push({
    id: 'skip-review-group', from: 'meeting', to: 'review', port: 'forward', title: '跳过并行组',
    condition: { fieldId: 'decision', operator: 'equals', value: 'keep' },
  });
  draft.transitions = draft.transitions.filter(edge => !['to-keep', 'recall'].includes(edge.id));
  draft.nodes = draft.nodes.filter(node => node.id !== 'keep');
  assert.throws(() => validatePublished(draft), /之前已完成的并行组/);
});
