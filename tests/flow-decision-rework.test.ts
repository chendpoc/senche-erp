import assert from 'node:assert/strict';
import test from 'node:test';
import { validateFlowTopology } from '../packages/database/src/flow-definition.ts';

test('decision nodes support conditional branches and one rework edge to a prior node', () => {
  const form = {
    fields: [
      { field_key: 'conclusion', label: '验收结论', type: 'select', storage_target: 'extra:conclusion', excel_column_key: 'conclusion', validation: { options: ['通过', '淘汰'] } },
    ],
  };
  const graph = {
    nodes: [
      { node_key: 'start', title: '开始', kind: 'start', stage_code: 'start', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
      { node_key: 'task', title: '办理', kind: 'task', stage_code: 'task', assignee_policy: { kind: 'owner' }, form_version_id: 'form/1', allowed_actions: ['submit'], field_permissions: {} },
      { node_key: 'decision', title: '决策', kind: 'decision', stage_code: 'decision', assignee_policy: { kind: 'role', id: 'quality_control' }, form_version_id: 'form/1', allowed_actions: ['approve', 'reject'], field_permissions: {} },
      { node_key: 'approved', title: '通过', kind: 'end', stage_code: 'approved', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
      { node_key: 'declined', title: '淘汰', kind: 'end', stage_code: 'declined', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
    ],
    transitions: [
      { from: 'start', to: 'task' },
      { from: 'task', to: 'decision' },
      { from: 'decision', to: 'approved', when: { field: 'conclusion', op: 'equals', value: '通过' } },
      { from: 'decision', to: 'declined', fallback: true },
      { from: 'decision', to: 'task', rework: true },
    ],
  };
  assert.equal(validateFlowTopology(graph, new Map([['form/1', form]])).transitions.length, 5);
});
