import assert from 'node:assert/strict';
import test from 'node:test';
import { parseDefinition, validatePublished, type Definition } from '../cloudfunctions/sencheWarehouse/workflow/definition.ts';
import { createWorkflowService, type Context, type Document, type WorkflowStore } from '../cloudfunctions/sencheWarehouse/workflow/service.ts';

const sampleId = 'sample-1';
const sampleScope = new Set([sampleId]);
const admin: Context = { workspaceId: 'north', actorId: 'admin', actorName: '仓库管理员', isAdmin: true,
  sampleIds: sampleScope, approvalCandidates: new Set(['user-2', 'user-3', 'mock-zhang-san']) };

function candidate(actorId: string, actorName: string): Context {
  return { ...admin, actorId, actorName, isAdmin: false, sampleIds: new Set(), approvalSampleIds: sampleScope };
}

function definition(candidateIds = ['user-2', 'user-3']): Definition {
  const nodes: Definition['nodes'] = [
    { id: 'start', kind: 'start', title: '建档', owner: '', formId: '' },
    { id: 'approval', kind: 'approval', title: '资料复核', owner: '', formId: '', candidateIds },
    { id: 'task', kind: 'task', title: '内部分拣', owner: '', formId: '' },
    { id: 'end', kind: 'end', title: '完成', owner: '', formId: '' },
  ];
  return {
    version: 1, nodes, forms: [],
    transitions: nodes.slice(0, -1).map((node, i) => ({ id: `path-${i}`, title: '继续', from: node.id, to: nodes[i + 1].id, port: 'forward' })),
    layout: Object.fromEntries(nodes.map((node, i) => [node.id, { x: i * 180, y: 0 }])),
  };
}

function makeStore(): WorkflowStore {
  const documents = new Map<string, Document>();
  return {
    async read(key) { return structuredClone(documents.get(key) ?? null); },
    async insert(key, value) {
      if (documents.has(key)) return false;
      documents.set(key, structuredClone(value));
      return true;
    },
    async update(key, revision, value) {
      if (documents.get(key)?.revision !== revision) return false;
      documents.set(key, structuredClone(value));
      return true;
    },
  };
}

function fixture(store = makeStore()) {
  const service = createWorkflowService(store);
  let sequence = 0;
  const call = (action: string, input: object, actor = admin) => service('workflow.' + action, input, actor);
  const write = (action: string, input: object, actor = admin) => call(action, { requestId: `workflow-approval-test-${++sequence}`, ...input }, actor);
  async function open() {
    assert.equal((await write('publish', { expectedRevision: 0, definition: definition() })).ok, true);
    assert.equal((await write('start', { sampleId, templateVersion: 1 })).ok, true);
    assert.equal((await write('complete', { sampleId, nodeId: 'start', expectedRevision: 1 })).ok, true);
  }
  return { call, write, open };
}

test('approval node requires unique candidates and an unconditional forward path', () => {
  assert.deepEqual(parseDefinition(definition()).nodes[1].candidateIds, ['user-2', 'user-3']);
  assert.throws(() => validatePublished(parseDefinition(definition([]))), /至少需要一位/);
  assert.throws(() => parseDefinition(definition(['user-2', 'user-2'])), /候选人重复/);
  const ordinaryWithCandidates = definition();
  ordinaryWithCandidates.nodes[1].kind = 'task';
  assert.throws(() => parseDefinition(ordinaryWithCandidates), /候选人配置无效/);
  const fallback = definition();
  fallback.transitions[1].fallback = true;
  assert.throws(() => validatePublished(parseDefinition(fallback)), /直接流转的审核通过出口/);
});

test('publishing accepts only configured active member IDs, and keeps mock IDs local', async () => {
  const { write } = fixture();
  for (const member of ['mock-zhang-san', 'user-99']) {
    const result = await write('publish', { expectedRevision: 0, definition: definition([member]) });
    assert.equal(result.code, 'WORKFLOW_INVALID');
    assert.match(result.message || '', /启用的仓库成员/);
  }
  assert.equal((await write('publish', { expectedRevision: 0, definition: definition() })).ok, true);
});

test('the first authorized approval advances the pinned revision and writes one actor to the timeline', async () => {
  const { call, write, open } = fixture();
  await open();
  assert.equal((await write('publish', { expectedRevision: 1, definition: definition(['user-3']) })).ok, true);
  const reviewer = candidate('user-2', '实际审核员');
  const second = candidate('user-3', '另一位审核员');
  const openRuntime = (await call('getRuntime', { sampleId }, reviewer)).data;
  assert.deepEqual(openRuntime?.nodes.map(node => node.id), ['approval']);
  assert.deepEqual(openRuntime?.tasks, [{ id: 'approval', title: '资料复核', kind: 'approval', form: null, actions: [] }]);

  const command = { sampleId, expectedRevision: 2, nodeId: 'approval', runtime: true, formId: '', values: {} };
  assert.deepEqual((await call('getRuntime', { sampleId })).data?.tasks, []);
  assert.equal((await write('complete', command)).code, 'WORKFLOW_ACCESS');
  assert.equal((await write('complete', command, candidate('user-9', '非候选人'))).code, 'WORKFLOW_ACCESS');
  assert.equal((await write('complete', command, { ...reviewer, approvalSampleIds: new Set() })).code, 'WORKFLOW_ACCESS');
  const formerOwner = { ...reviewer, sampleIds: sampleScope, approvalSampleIds: new Set<string>() };
  const formerRuntime = await call('getRuntime', { sampleId }, formerOwner);
  assert.equal(formerRuntime.data?.currentNodeId, 'approval');
  assert.deepEqual(formerRuntime.data?.tasks, []);
  assert.equal((await write('complete', command, formerOwner)).code, 'WORKFLOW_ACCESS');
  assert.equal((await write('complete', { ...command, runtime: false, values: { action: 'fake' } }, reviewer)).code, 'WORKFLOW_INVALID');

  const firstInput = { ...command, requestId: 'approval-first-attempt', actorId: 'user-3', actorName: '伪造审核人' };
  const [first, other] = await Promise.all([call('complete', firstInput, reviewer), write('complete', command, second)]);
  assert.deepEqual(first.data, { revision: 3, replayed: false });
  assert.equal(other.code, 'WORKFLOW_CONFLICT');
  assert.equal((await write('complete', command, second)).code, 'WORKFLOW_CONFLICT');
  assert.deepEqual((await call('complete', firstInput, reviewer)).data, { revision: 3, replayed: true });
  assert.equal((await call('complete', firstInput, second)).ok, false);
  assert.equal((await write('complete', { ...command, expectedRevision: 3, nodeId: 'task' }, reviewer)).code, 'WORKFLOW_ACCESS');

  const approved = (await call('getInstance', { sampleId })).data;
  assert.equal(approved?.templateVersion, 1);
  assert.equal(approved?.currentNodeId, 'task');
  const approvals = approved?.events.filter(event => event.nodeId === 'approval') ?? [];
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0].actorId, 'user-2');
  assert.equal(approvals[0].approverName, '实际审核员');
  const timeline = (await call('getProgress', { sampleId }, reviewer)).data;
  assert.deepEqual(timeline?.nodes, [{ id: 'approval', title: '资料复核', kind: 'approval', parentId: '', status: 'done',
    at: approvals[0].at, approverName: '实际审核员' }]);
  assert.deepEqual(timeline?.transitions, []);
  assert.deepEqual((await call('getProgress', { sampleId }, second)).data, timeline);
  assert.equal((await call('getProgress', { sampleId }, candidate('user-9', '非候选人'))).code, 'WORKFLOW_ACCESS');
  assert.equal(JSON.stringify(timeline).includes('user-2'), false);
});

test('a checked warehouse revision requires atomic storage and a mismatch never falls back to an ordinary write', async () => {
  const input = { sampleId, nodeId: 'approval', expectedRevision: 2, requestId: 'approval-with-warehouse-cas' };
  const reviewer = { ...candidate('user-2', '实际审核员'), warehouseRevision: 11 };
  const unsupported = fixture();
  await unsupported.open();
  assert.equal((await unsupported.call('complete', input, reviewer)).code, 'WORKFLOW_SETUP');
  assert.equal((await unsupported.call('getInstance', { sampleId })).data?.revision, 2);

  const storage = makeStore();
  const compared: [number, number][] = [];
  storage.updateApproval = async (key, flowRevision, next, warehouseRevision) => {
    compared.push([flowRevision, warehouseRevision]);
    return warehouseRevision === 12 && await storage.update(key, flowRevision, next);
  };
  const guarded = fixture(storage);
  await guarded.open();
  assert.equal((await guarded.call('complete', input, reviewer)).code, 'WORKFLOW_CONFLICT');
  assert.equal((await guarded.call('getInstance', { sampleId })).data?.revision, 2);
  assert.deepEqual((await guarded.call('complete', input, { ...reviewer, warehouseRevision: 12 })).data,
    { revision: 3, replayed: false });
  assert.deepEqual(compared, [[2, 11], [2, 12]]);
});
