import assert from 'node:assert/strict';
import test from 'node:test';
import { graphObject } from '../packages/database/src/flow-fields.ts';

test('workflow transitions accept a Chinese display label without changing routing', () => {
  const graph = graphObject.parse({
    nodes: [
      { node_key: 'start', title: '开始', kind: 'start', stage_code: 'start', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
      { node_key: 'end', title: '结束', kind: 'end', stage_code: 'end', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
    ],
    transitions: [{ from: 'start', to: 'end', label: '审核通过', fallback: true }],
  });
  assert.equal(graph.transitions[0].label, '审核通过');
  assert.equal(graph.transitions[0].fallback, true);
});
