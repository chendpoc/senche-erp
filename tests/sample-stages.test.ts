import assert from 'node:assert/strict';
import test from 'node:test';
import {
  actionNeedsComment,
  canWriteWorkflowField,
  canRetryWorkflowRead,
  emptyWorkflowValue,
  expandedForms,
  personalStages,
  reconcileWorkflowDraft,
  stageAction,
  stageSections,
  workflowOptionAllowed,
} from '../packages/utils/src/workflow-stage.ts';
import { stageOverview } from '../packages/database/src/flow-runtime/stage-overview.ts';
import { decodeFlowContexts } from '../packages/database/src/flow-runtime/context.ts';
import { reviewFields } from '../packages/database/src/flow-runtime/review-fields.ts';
import type { NodeConfig, FormSchema } from '../packages/database/src/flow-fields.ts';

const definitionId = 'standard-sample-v21';

test('workflow recovery retains transient read failures and typed version conflicts only', () => {
  for (const status of [0,408,429,503]) assert.ok(canRetryWorkflowRead({status}));
  for (const code of ['CONFLICT_VERSION_MISMATCH','VERSION_CONFLICT'])
    assert.ok(canRetryWorkflowRead({status:409,code}));
  assert.equal(canRetryWorkflowRead({status:409,code:'TASK_CLOSED'}),false);
  for (const status of [401,403,404])
    assert.equal(canRetryWorkflowRead({status,code:'VERSION_CONFLICT'}),false);
});

test('personal stages share form references, de-duplicate live tasks and never activate an unselected step', () => {
  const extra = {
    nodeKey: 'other',
    title: '供应商补充',
    fields: [],
    formVersionId: 'f/1',
    allowedActions: ['update' as const],
  };
  const view = {
    sampleId: 'sample',
    instanceId: 'instance',
    expectedVersion: 4,
    nodeKey: 'N6B_PRICING_BOM',
    definitionId,
    status: 'active',
    allowedActions: ['submit' as const, 'update' as const],
    title: '核价',
    fields: [],
    submitBlocked: '等待报价',
    activeNodes: [
      { nodeKey: 'other', title: '其他', status: 'ready' },
      ...Array(2).fill({ nodeKey: 'N6B_PRICING_BOM', title: '核价', status: 'active' }),
    ],
    boundForms: [extra],
  };
  const { selected, sample } = personalStages(view);
  assert.deepEqual(
    sample.infos.map((n) => n.id),
    ['other', 'N6B_PRICING_BOM'],
  );
  assert.equal(sample.forms.main, view);
  assert.equal(sample.forms[sample.infos[0].extraFormRefs[0]], extra);
  assert.equal(selected.actions[0].enable, false);
  assert.equal(selected.actions[1].enable, true);
  assert.equal(selected.enable, true);
  assert.equal(sample.infos[0].actions.length, 0);
  assert.equal(personalStages({ ...view, allowedActions: [] }).selected.enable, false);
  assert.equal(stageAction(extra, 'update').label, '暂存');
});

test('field and action semantics match for false, zero, rejected fields, meeting returns and final approval', () => {
  for (const value of [undefined, null, '', '   ', []]) {
    assert.equal(emptyWorkflowValue(value), true);
    assert.equal(
      canWriteWorkflowField({ permission: 'supplement_only', value }, 'supplement'),
      true,
    );
  }
  for (const value of [0, false, [''], {}]) {
    assert.equal(canWriteWorkflowField({ permission: 'fill_once', value }, 'submit'), false);
    assert.equal(canWriteWorkflowField({ permission: 'supplement_only', value }, 'approve'), false);
  }
  assert.equal(canWriteWorkflowField({ permission: 'editable' }, 'reject'), false);
  assert.equal(canWriteWorkflowField({ permission: 'readonly' }, 'update'), false);
  const n = { definitionId, nodeKey: 'N7_EXEC_OFFICE' };
  assert.equal(stageAction(n, 'reject').chooseTargets, true);
  assert.equal(actionNeedsComment(stageAction(n, 'reject'), undefined), true);
  assert.equal(actionNeedsComment(stageAction(n, 'submit'), undefined, true), true);
  const approve = stageAction({ ...n, nodeKey: 'N8_CEO_APPROVE' }, 'approve');
  assert.equal(actionNeedsComment(approve, 'decline'), true);
  assert.equal(actionNeedsComment(approve, 'order'), false);
  assert.equal(workflowOptionAllowed({ ...n, nodeKey: 'END_KEEP' }, 'keep_sample'), false);
  assert.equal(workflowOptionAllowed({ ...n, nodeKey: 'N5_PRODUCT_MEETING' }, 'keep_sample'), true);
});

function node(key: string): NodeConfig {
  return {
    node_key: key,
    title: key,
    kind: 'task',
    stage_code: key,
    assignee_policy: { kind: 'owner' },
    field_permissions: {},
    allowed_actions: ['submit'],
  } as NodeConfig;
}

test('newly appended definition is displayed in graph order, two returns keep three results, no admin impersonation', () => {
  const keys = ['buyer', 'pricing', 'audit', 'design', 'logistics'];
  const live = ['pricing', 'logistics'];
  const graph = {
    nodes: [
      node('first'),
      { ...node('split'), kind: 'parallel_fork' as const },
      ...keys.map(node),
      { ...node('join'), kind: 'parallel_join' as const },
      node('review'),
      node('inserted'),
      { ...node('next-split'), title: 'split', kind: 'parallel_fork' as const },
      node('post-review'),
    ],
    transitions: [
      { from: 'first', to: 'inserted' },
      { from: 'inserted', to: 'split' },
      ...keys.flatMap((k) => [
        { from: 'split', to: k },
        { from: k, to: 'join' },
      ]),
      { from: 'join', to: 'review' },
      { from: 'review', to: 'next-split' },
      { from: 'next-split', to: 'post-review' },
      ...live.map((k) => ({ from: 'review', to: k, rework: true })),
    ],
  };
  const [ctx] = decodeFlowContexts({
    instances: [
      {
        id: 'i',
        sample_id: 's',
        version_id: 'v',
        current_node_key: 'pricing',
        status: 'active',
        state: {
          activeNodes: live,
          completedNodes: ['first', 'inserted', 'split', 'buyer', 'audit', 'design'],
        },
      },
    ],
    versions: [{ id: 'v', definition_id: definitionId, graph }],
    forms: [],
    categoryPaths: [],
    samples: [
      { id: 's', version: 6, status: 'active', owner_id: null, category_id: null, extra_data: {} },
    ],
    tasks: live.map((k) => ({
      id: k,
      instance_id: 'i',
      node_id: k,
      assignee_user_id: 'person',
      assignee_role_id: null,
      status: 'needs_rework',
    })),
  });
  const facts = {
    selected: null,
    definitionNumber: 4,
    historyPage: 1,
    hasMoreHistory: false,
    submissions: [],
    blind: false,
    schemas: {},
    refs: {},
    files: {},
    tasks: [
      ...keys.map((k) => ({ id: k + '-old', node: k, round: 1, status: 'completed' })),
      ...live.map((k) => ({ id: k, node: k, round: 2, status: 'needs_rework', assignee: '同事' })),
      { id: 'co-assignee', node: 'pricing', round: 2, status: 'needs_rework', assignee: '同事二' },
    ],
  };
  const overview = stageOverview(
    ctx,
    { userId: 'reader', clientScope: 'web' },
    { roleIds: ['warehouse_manager'], permissions: ['workflow:node:submit'] },
    facts,
    [],
  );
  assert.deepEqual(
    overview.infos.map((n) => n.id),
    ['first', 'inserted', ...keys, 'review', 'post-review'],
  );
  assert.equal(overview.summary, 'split · 5 项中已完成 3 项，2 项待重办');
  assert.equal(overview.definitionVersionId, 'v');
  assert.equal(overview.nextStep, '齐套后进入 review');
  assert.deepEqual(overview.infos.find((n) => n.id === 'inserted')?.next, keys);
  assert.deepEqual(overview.infos.find((n) => n.id === 'pricing')?.next, ['review']);
  assert.deepEqual(
    stageSections(overview)[0].rows.map((n) => n.id),
    live,
  );
  assert.ok(overview.infos.every((n) => !n.actionable && !n.enable && n.actions.length === 0));
  assert.deepEqual(overview.forms, {});
  assert.equal(overview.infos.find((n) => n.id === 'pricing')?.rounds, 2);
  const detail = { ...overview, selectedStageId: 'pricing' };
  for (const mismatch of [
    { id: 'foreign' },
    { instanceId: 'i2' },
    { definitionVersionId: 'other' },
    { expectedVersion: 7 },
    { selectedStageId: 'design' },
    { blind: true },
    { archived: true },
  ]) {
    assert.throws(() => expandedForms(overview, 'pricing', { ...detail, ...mismatch }), /刷新/);
  }
});

test('review hides identities, free text and files during blind review, with field denials still honored', () => {
  const schema = {
    fields: [
      { field_key: 'owner_id', type: 'number' },
      { field_key: 'count', type: 'number' },
      { field_key: 'memo', type: 'short_text' },
      { field_key: 'photo', type: 'image' },
      { field_key: 'amount', type: 'decimal' },
    ].map((f) => ({ ...f, label: f.field_key, storage_target: 'extra:' + f.field_key })),
  } as FormSchema;
  const n = node('first');
  for (const f of schema.fields) n.field_permissions[f.field_key] = 'readonly';
  n.role_permissions = { warehouse_manager: { amount: 'hidden' } };
  const values = {
    owner_id: 111,
    count: 0,
    memo: '买手姓名',
    photo: ['cloud://fixture/image'],
    amount: 9,
  };
  const project = (blind: boolean) =>
    reviewFields(n, schema, values, ['warehouse_manager'], blind).map((f) => f.field_key);
  assert.deepEqual(project(true), ['count']);
  assert.deepEqual(project(false), ['owner_id', 'count', 'memo', 'photo']);
});

test('only a live, still writable assignment can adopt a previous draft after a conflict', () => {
  const first = {
    sampleId: 's',
    instanceId: 'i',
    nodeKey: 'n',
    activeTaskId: 'task',
    allowedActions: ['update' as const],
    fields: ['qty', 'risk', 'same', 'fresh', 'lost'].map((field_key) => ({
      field_key,
      type: 'number',
      permission: 'editable',
      value: 1,
    })),
  };
  const edits = { qty: 0, risk: false, same: 1, fresh: 2, lost: 9 };
  const next = {
    ...first,
    fields: first.fields.map((f) => ({
      ...f,
      permission: f.field_key === 'lost' ? 'readonly' : 'editable',
      value: f.field_key === 'qty' ? 1 : 2,
    })),
  };
  assert.deepEqual(reconcileWorkflowDraft(first, next, 'update', edits), {
    values: { qty: 0, risk: false },
    conflicts: ['risk'],
    dropped: true,
  });
  for (const mismatch of [
    { sampleId: 'x' },
    { instanceId: 'x' },
    { nodeKey: 'x' },
    { activeTaskId: 'x' },
    { activeTaskId: undefined },
    { allowedActions: [] },
  ])
    assert.equal(
      reconcileWorkflowDraft(first, { ...next, ...mismatch }, 'update', edits),
      undefined,
    );
  const bound = { ...first, taskId: 'b', formVersionId: 'v1', activeTaskId: undefined };
  assert.deepEqual(reconcileWorkflowDraft(bound, bound, 'update', { qty: 0 })?.values, { qty: 0 });
  assert.equal(
    reconcileWorkflowDraft(bound, { ...bound, formVersionId: 'v2' }, 'update', edits),
    undefined,
  );
  assert.equal(
    reconcileWorkflowDraft(bound, { ...bound, taskId: 'new' }, 'update', edits),
    undefined,
  );
});
