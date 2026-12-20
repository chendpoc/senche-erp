import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createField,
  createNode,
  createWorkflowDraft,
  layoutWorkflow,
  removeNode,
  validateWorkflow,
  workflowRoles,
  type PublishedForm,
  type WorkflowDraft,
} from '../apps/web/src/admin/config-model.ts';

test('internal forms only offer the two daily handling roles after the four-role cutover', () => {
  assert.deepEqual(workflowRoles.map(r => r.value), ['warehouse_manager', 'internal_buyer']);
});

test('visual configuration generates technical identifiers and preserves layout coordinates', () => {
  const field = createField('reference', []);
  assert.match(field.field_key, /^field_/);
  assert.match(field.storage_target, /^extra:[A-Za-z][A-Za-z0-9_]{0,95}$/);
  assert.equal(field.storage_target, 'extra:' + field.field_key);
  assert.equal(field.reference, 'biz_supplier');
  const start = createNode('start', []),
    end = createNode('end', [start]);
  assert.match(start.node_key, /^node_/);
  assert.equal(start.stage_code, start.node_key);
  const draft = layoutWorkflow({ nodes: [start, end], transitions: [{ from: start.node_key, to: end.node_key }] });
  assert.ok(draft.nodes[1].layout!.x > draft.nodes[0].layout!.x);
  assert.equal(draft.nodes[0].layout!.y, draft.nodes[1].layout!.y);
});

test('default workflow has unique positions and a serial main chain', () => {
  const draft = createWorkflowDraft();
  assert.deepEqual(draft.nodes.map((node) => node.layout?.x), [40, 320, 600]);
  assert.deepEqual(
    draft.transitions.map((edge) => [edge.from, edge.to]),
    [
      [draft.nodes[0].node_key, draft.nodes[1].node_key],
      [draft.nodes[1].node_key, draft.nodes[2].node_key],
    ],
  );
});

test('Chinese validation locates missing forms, start/end, isolated nodes and invalid rework', () => {
  const start = createNode('start', []),
    task = createNode('task', [start]),
    end = createNode('end', [task]),
    isolated = createNode('task', [end]);
  const draft: WorkflowDraft = {
    nodes: [start, task, end, isolated],
    transitions: [
      { from: start.node_key, to: task.node_key },
      { from: task.node_key, to: end.node_key },
    ],
  };
  const issues = validateWorkflow(draft, []);
  assert.ok(issues.some((issue) => issue.message.includes('尚未挂载表单') && issue.nodeKey === task.node_key));
  assert.ok(issues.some((issue) => issue.message.includes('孤立节点') && issue.nodeKey === isolated.node_key));
  assert.ok(issues.some((issue) => issue.message.includes('缺少流向下一节点')));
  const missingStart = validateWorkflow({ nodes: [end], transitions: [] }, []);
  assert.ok(missingStart.some((issue) => issue.message.includes('有且仅有一个')));
  const missingEnd = validateWorkflow({ nodes: [start], transitions: [] }, []);
  assert.ok(missingEnd.some((issue) => issue.message.includes('至少包含一个「结束」节点')));
  const form: PublishedForm = { id: 'form/1', name: '提报单', number: 1, snapshot: { fields: [] } };
  task.form_version_id = form.id;
  isolated.form_version_id = form.id;
  const forward = layoutWorkflow(draft);
  assert.ok(!validateWorkflow(forward, [form]).some((issue) => issue.message.includes('尚未挂载')));
  const rework = { from: start.node_key, to: end.node_key, rework: true };
  assert.ok(validateWorkflow({ ...forward, transitions: [...forward.transitions, rework] }, [form])
    .some((issue) => issue.message.includes('只能退回到前置节点')));
  const withoutNode = removeNode(forward, isolated.node_key);
  assert.equal(withoutNode.nodes.some((node) => node.node_key === isolated.node_key), false);
});
