import assert from 'node:assert/strict';
import test from 'node:test';
import { layoutSampleFlow } from '../apps/web/src/admin/sample-flow-layout.ts';
import {
  canWriteWorkflowField,
  displaySampleStatus,
  sampleActionLabel,
  sampleLocationPatch,
  sampleEventSummary,
} from '../apps/web/src/admin/sample-format.ts';
import type { SampleFlow } from '../apps/web/src/admin/model.ts';

test('sample canvas lays out parallel branches, joins and read-only rework edges', () => {
  const flow: SampleFlow = {
    status: 'active',
    activeNodes: ['N3', 'N4'],
    completedNodes: ['N1', 'N2'],
    nodes: [
      { key: 'N1', title: '提报', kind: 'start', state: 'completed' },
      { key: 'N2', title: '分支', kind: 'parallel_fork', state: 'completed' },
      { key: 'N3', title: '品控', kind: 'task', state: 'current' },
      { key: 'N4', title: '核价', kind: 'task', state: 'current' },
      { key: 'N5', title: '汇合', kind: 'parallel_join', state: 'pending' },
    ],
    transitions: [
      { from: 'N1', to: 'N2' },
      { from: 'N2', to: 'N3' },
      { from: 'N2', to: 'N4' },
      { from: 'N3', to: 'N5' },
      { from: 'N4', to: 'N5' },
      { from: 'N5', to: 'N1', rework: true },
    ],
  };
  const layout = layoutSampleFlow(flow);
  const at = (key: string) => layout.nodes.find((node) => node.key === key)!;
  assert.equal(at('N3').x, at('N4').x);
  assert.notEqual(at('N3').y, at('N4').y);
  assert.ok(at('N5').x > at('N3').x);
  assert.equal(layout.edges.length, 6);
  assert.equal(layout.edges.filter((edge) => edge.rework).length, 1);
  assert.ok(layout.width >= 880);
});

test('workflow field editability follows the selected action and original value', () => {
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'submit'), true);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'update'), true);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'old' }, 'reject'), false);
  assert.equal(canWriteWorkflowField({ permission: 'supplement_only', value: null }, 'supplement'), true);
  assert.equal(canWriteWorkflowField({ permission: 'supplement_only', value: 'filled' }, 'supplement'), false);
  assert.equal(canWriteWorkflowField({ permission: 'fill_once', value: '' }, 'submit'), true);
  assert.equal(canWriteWorkflowField({ permission: 'fill_once', value: 'filled' }, 'submit'), false);
  assert.equal(canWriteWorkflowField({ permission: 'readonly', value: 'x' }, 'update'), false);
  assert.equal(canWriteWorkflowField({ permission: 'editable', value: 'x' }, 'approve'), true);
});

test('sample edit sends location fields only when they actually change', () => {
  assert.deepEqual(sampleLocationPatch({ shelfId: undefined, status: 'stored' }, { status: 'stored' }), {});
  assert.deepEqual(
    sampleLocationPatch({ shelfId: 'A', status: 'stored' }, { shelfId: 'A', status: 'stored' }),
    {},
  );
  assert.deepEqual(
    sampleLocationPatch({ shelfId: 'A', status: 'stored' }, { shelfId: 'B', status: 'sealed' }),
    { shelfId: 'B', status: 'sealed' },
  );
});

test('selection stage does not replace the separate stock label', () => {
  assert.equal(displaySampleStatus({
    deliveryMode: 'onsite', status: 'END', selectionStage: 'END', inventoryStatus: 'stored',
  }), 'stored');
  assert.equal(sampleActionLabel('workflow.skip'), '本品跳过');
});

test('onsite display status agrees with filtering until stored or sealed', () => {
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'pending' }), 'onsite');
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'stored' }), 'stored');
  assert.equal(displaySampleStatus({ deliveryMode: 'onsite', status: 'sealed' }), 'sealed');
  assert.equal(displaySampleStatus({ deliveryMode: 'courier', status: 'pending' }), 'pending');
});

test('timeline labels and summaries expose concise changes without requiring presentation markup', () => {
  assert.equal(sampleActionLabel('inbound.confirm'), '确认入库');
  assert.equal(sampleActionLabel('workflow.reject'), '退回');
  assert.equal(sampleEventSummary({ detail: { fields: ['name', 'quantity'] } } as never), '更新字段：name、quantity');
  assert.equal(
    sampleEventSummary({ detail: [{ field_key: 'quantity', old_value: 1, new_value: 2 }] } as never),
    'quantity：1 → 2',
  );
  assert.equal(sampleEventSummary({ comment: '资料已复核', detail: {} } as never), '资料已复核');
});
