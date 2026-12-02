import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { seedDraft } from '../demos/workflow-editor/src/model.ts';
import { createWorkflowService } from '../cloudfunctions/sencheWarehouse/workflow/service.ts';
import type { Document, WorkflowStore } from '../cloudfunctions/sencheWarehouse/workflow/service.ts';
import { createCloudbaseWorkflowStore } from '../cloudfunctions/sencheWarehouse/workflow/cloudbase-store.ts';

const require = createRequire(import.meta.url);
const { createHandler, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { admittedFixtureDocument, admitFixtureMembers } = require('../scripts/demo/phone-fixture.cts');
const scope = { workspaceId: 'warehouse-a', actorId: 'admin', isAdmin: true, sampleIds: new Set(['sample-1', 'sample-2']) };

function memoryStore(): WorkflowStore {
  const rows = new Map<string, Document>();
  return {
    async read(key) { return structuredClone(rows.get(key) ?? null); },
    async insert(key, value) {
      if (rows.has(key)) return false;
      rows.set(key, structuredClone(value));
      return true;
    },
    async update(key, revision, value) {
      if (rows.get(key)?.revision !== revision) return false;
      rows.set(key, structuredClone(value));
      return true;
    },
  };
}

function fixture() {
  const service = createWorkflowService(memoryStore());
  let sequence = 0;
  const call = (action: string, args: object = {}, context = scope) =>
    service('workflow.' + action, args, context);
  const write = (action: string, args: object) => call(action, { ...args, requestId: 'test-workflow-command-' + ++sequence });
  async function prepare() {
    assert.equal((await write('saveDraft', { expectedRevision: 0, draft: seedDraft() })).ok, true);
    assert.equal((await write('publish', { expectedRevision: 1 })).ok, true);
    assert.equal((await write('start', { sampleId: 'sample-1', templateVersion: 1 })).ok, true);
  }
  return { call, write, prepare };
}

test('form writes, parallel join and selective rework persist together', async () => {
  const { call, write, prepare } = fixture();
  await prepare();
  const sampleId = 'sample-1';
  const complete = (expectedRevision: number, nodeId: string, extra = {}) =>
    write('complete', { sampleId, expectedRevision, nodeId, ...extra });
  assert.equal((await complete(1, 'pricing')).ok, true);
  assert.equal((await complete(2, 'meeting', { values: { decision: 'go', packaging: '纸盒', opinion: '先复核规格' } })).ok, true);
  const work = (await call('getInstance', { sampleId })).data;
  assert.equal(work?.currentNodeId, 'work');
  assert.deepEqual(work?.pendingTasks, ['bom', 'quality', 'design', 'buyer']);
  assert.deepEqual(work?.sampleFields, { packaging: '纸盒' });
  assert.deepEqual(work?.events.at(-1).fields, { decision: 'go', opinion: '先复核规格' });
  for (const [index, taskId] of ['bom', 'quality', 'design', 'buyer'].entries()) {
    assert.equal((await complete(3 + index, 'work', { taskId })).ok, true);
    assert.equal((await call('getInstance', { sampleId })).data?.currentNodeId, index < 3 ? 'work' : 'review');
  }
  assert.equal((await complete(7, 'review', { values: { action: 'revise' }, reason: '规格调整', reopenTaskIds: ['design'] })).ok, true);
  assert.deepEqual((await call('getInstance', { sampleId })).data?.pendingTasks, ['design']);
  assert.equal((await complete(8, 'work', { taskId: 'design' })).ok, true);
  assert.equal((await complete(9, 'review', { values: { action: 'approve' } })).ok, true);
  assert.equal((await call('getInstance', { sampleId })).data?.status, 'finished');
});

test('workflow CAS rejects a concurrent command and supports exact replay', async () => {
  const { call, prepare } = fixture();
  await prepare();
  const input = { sampleId: 'sample-1', nodeId: 'pricing', expectedRevision: 1, requestId: 'command-from-client-01' };
  const [a, b] = await Promise.all([call('complete', input), call('complete', { ...input, requestId: 'command-from-client-02' })]);
  assert.equal(a.ok, true);
  assert.equal(b.code, 'WORKFLOW_CONFLICT');
  assert.deepEqual((await call('complete', input)).data, { revision: 2, replayed: true });
  assert.equal((await call('complete', { ...input, values: { action: 'go' } })).code, 'WORKFLOW_CONFLICT');
  const state = (await call('getInstance', { sampleId: 'sample-1' })).data;
  assert.equal(state?.revision, 2);
  assert.equal(state?.events.length, 2);
});

test('template snapshots stay pinned, and invalid fields or roles produce no mutation', async () => {
  const { call, write, prepare } = fixture();
  await prepare();
  const draft = seedDraft();
  draft.nodes[1].title = '新版产品会';
  assert.equal((await write('saveDraft', { expectedRevision: 2, draft })).ok, true);
  assert.equal((await write('publish', { expectedRevision: 3 })).ok, true);
  assert.equal((await write('start', { sampleId: 'sample-2', templateVersion: 2 })).ok, true);
  const one = (await call('getInstance', { sampleId: 'sample-1' })).data;
  const two = (await call('getInstance', { sampleId: 'sample-2' })).data;
  assert.equal(one?.templateVersion, 1);
  assert.equal(two?.templateVersion, 2);
  assert.equal(one?.definition.nodes[1].title, '产品会决策');
  const missing = { ...scope, sampleIds: new Set<string>() };
  assert.equal((await call('getInstance', { sampleId: 'sample-1' }, missing)).code, 'WORKFLOW_ACCESS');
  assert.equal((await call('getInstance', { sampleId: 'sample-1' }, { ...scope, isAdmin: false })).code, 'WORKFLOW_ACCESS');
  assert.equal((await write('complete', {
    sampleId: 'sample-1', expectedRevision: 1, nodeId: 'pricing', values: { stock: '100' },
  })).code, 'WORKFLOW_INVALID');
  assert.equal((await call('getInstance', { sampleId: 'sample-1' })).data?.revision, 1);
});

test('SDK adapter writes only at the expected version and never uses a client document id', async () => {
  type Row = { _id: string; revision: number; payload: string };
  const rows = new Map<string, Row>();
  const store = createCloudbaseWorkflowStore({
    where(query) {
      return {
        limit() { return { async get() { const row = rows.get(query._id); return { data: row ? [row] : [] }; } }; },
        async update({ data }) {
          assert.match(query._id, /^[a-f\d]{64}$/);
          const row = rows.get(query._id);
          if (!row || row.revision !== query.revision) return { stats: { updated: 0 } };
          rows.set(query._id, { _id: query._id, ...data });
          return { stats: { updated: 1 } };
        },
      };
    },
    async add({ data }) { rows.set(data._id, data); },
  });
  const run = createWorkflowService(store);
  assert.equal((await run('workflow.saveDraft', { draft: seedDraft(), expectedRevision: 0, requestId: 'save-with-sdk-0001' }, scope)).ok, true);
  assert.equal((await run('workflow.publish', { expectedRevision: 1, requestId: 'publish-with-sdk-1' }, scope)).ok, true);
  const value = (await run('workflow.getDraft', {}, scope)).data;
  assert.equal(value?.publishedVersion, 1);
  assert.equal(rows.size, 1);
});

test('cloud function uses admission and the warehouse role before dispatching a workflow action', async () => {
  const admin = 'openid-admin-0000000000000000';
  const buyer = 'openid-buyer-0000000000000000';
  const workflow = createWorkflowService(memoryStore());
  let doc = admittedFixtureDocument(admin);
  const handler = createHandler({
    workflow, allowLegacyEnrollment: true,
    read: async () => structuredClone(doc),
    commit: async (rev: number, payload: string) => {
      doc = { revision: rev + 1, payload: admitFixtureMembers(payload) };
      return true;
    },
  });
  const raw = (openid: string, action: string, args: unknown[] = []) =>
    handler({ action, args, role: 'admin', WORKSPACE: 'other' }, { OPENID: openid, APPID: APP_ID, ENV: 'isolated-test-env' });
  assert.equal((await raw(admin, 'getSnapshot')).ok, true);
  assert.equal((await raw(admin, 'addUser', [{ name: '买手', role: 'buyer', openId: buyer }])).ok, true);
  assert.equal((await raw(buyer, 'workflow.getDraft')).code, 'WORKFLOW_ACCESS');
  assert.equal((await raw(admin, 'workflow.getDraft')).code, 'WORKFLOW_ACCESS');
  assert.equal((await raw(admin, 'workflow.publish', [{ definition: seedDraft() }])).code, 'WORKFLOW_ACCESS');
  assert.equal((await raw(admin, 'workflow.complete', [{ sampleId: 'missing-1' }])).code, 'WORKFLOW_ACCESS');
});

test('progress projection permits scoped readers and excludes form values and reasons', async () => {
  const { call, write, prepare } = fixture();
  await prepare();
  const sampleId = 'sample-1';
  const complete = (expectedRevision: number, nodeId: string, extra = {}) =>
    write('complete', { sampleId, expectedRevision, nodeId, ...extra });
  assert.equal((await complete(1, 'pricing')).ok, true);
  assert.equal((await complete(2, 'meeting', { values: { decision: 'go', packaging: '保密包装', opinion: '保密记录' } })).ok, true);
  assert.equal((await complete(3, 'work', { taskId: 'quality' })).ok, true);
  const reader = { ...scope, isAdmin: false, actorId: 'buyer', sampleIds: new Set([sampleId]) };
  const view = (await call('getProgress', { sampleId }, reader)).data;
  assert.equal(view?.nodes.find(node => node.id === 'work')?.status, 'active');
  assert.equal(view?.nodes.find(node => node.id === 'quality')?.status, 'done');
  assert.equal(view?.nodes.find(node => node.id === 'bom')?.status, 'active');
  assert.equal(view?.transitions.find(route => route.from === 'meeting' && route.to === 'work')?.taken, true);
  assert.doesNotMatch(JSON.stringify(view), /保密|actorId|sampleFields|formId|fields|reason/);
  assert.equal((await call('getInstance', { sampleId }, reader)).code, 'WORKFLOW_ACCESS');
  assert.equal((await call('getProgress', { sampleId: 'sample-2' }, reader)).code, 'WORKFLOW_ACCESS');
  assert.equal((await call('getProgress', { sampleId }, { ...reader, workspaceId: 'warehouse-b' })).data, null);
});

test('published portable JSON pins the form version and runs validated mobile values exactly once', async () => {
  const { call, write } = fixture();
  const draft = seedDraft();
  const form = {
    schemaVersion: 1, id: 'quote', title: '初筛核价', description: '',
    fields: [
      { id: 'amount', key: 'amount', label: '核价', type: 'number', min: 1, required: true, width: 'full' },
    ],
  };
  // The seeded pricing node is the start. Add a genuine task between start and the meeting.
  const route = draft.transitions.find(edge => edge.from === 'pricing')!;
  const destination = route.to;
  draft.nodes.push({ id: 'quote', kind: 'task', title: '核价办理', owner: '', formId: '' });
  draft.layout.quote = { x: 10, y: 40 };
  route.to = 'quote';
  draft.transitions.push({ id: 'quoted', from: 'quote', to: destination, title: '完成报价', port: 'forward' });
  const definition = { ...draft, portableForms: [{ nodeId: 'quote', schema: form }] };
  assert.equal((await write('publish', { expectedRevision: 0, definition })).ok, true);
  assert.equal((await write('start', { sampleId: 'sample-1', templateVersion: 1 })).ok, true);
  assert.equal((await write('publish', { expectedRevision: 1, definition: {
    ...definition, portableForms: [{ nodeId: 'quote', schema: { ...form, title: '新版核价' } }],
  } })).ok, true);
  const reader = { ...scope, isAdmin: false, actorId: 'buyer' };
  const zero = await call('getRuntime', { sampleId: 'sample-2' }, reader);
  assert.equal(zero.data, null);
  const sampleId = 'sample-1';
  assert.equal((await write('complete', { sampleId, expectedRevision: 1, nodeId: 'pricing' })).ok, true);
  const runtime = (await call('getRuntime', { sampleId })).data;
  assert.equal(runtime?.currentNodeId, 'quote');
  assert.equal(runtime?.templateVersion, 1);
  assert.deepEqual(runtime?.tasks[0].form, form);
  assert.deepEqual((await call('getRuntime', { sampleId }, reader)).data?.tasks, []);
  const input = { sampleId, runtime: true, expectedRevision: 2, nodeId: 'quote', formId: 'quote', requestId: 'mobile-quote-submission' };
  assert.equal((await call('complete', { ...input, values: { amount: 0 } })).code, 'WORKFLOW_INVALID');
  assert.equal((await call('complete', { ...input, values: { amount: 52.5, unknown: 'bad' } })).code, 'WORKFLOW_INVALID');
  assert.equal((await call('complete', { ...input, values: { amount: 52.5 } })).ok, true);
  assert.equal((await call('complete', { ...input, values: { amount: 52.5 } })).data?.replayed, true);
  assert.equal((await call('getInstance', { sampleId })).data?.events.at(-1).fields.amount, 52.5);
});

test('trusted Web session publishes JSON while the same native admin cannot', async () => {
  const { adminHttp, adminUrl } = require('../cloudfunctions/sencheWarehouse/admin/http.ts');
  const { webFixture } = require('../scripts/demo/web-admin-fixture.ts');
  const fixture = await webFixture(undefined, createWorkflowService(memoryStore()));
  const http = adminHttp(adminUrl, fixture.web, '.');
  const post = (action: string, args: unknown[], cookie?: string) => http({
    path: '/mini', httpMethod: 'POST',
    headers: { origin: 'https://senche.space', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ action, args }),
  });
  const publish = { definition: seedDraft(), expectedRevision: 0, requestId: 'web-release-test-01234' };
  assert.equal((await fixture.native('workflow.publish', [publish])).code, 'WORKFLOW_ACCESS');
  assert.equal((await post('workflow.publish', [publish])).statusCode, 401);
  const code = await fixture.native('issueWebLogin');
  const login = await post('webLogin', [code.data.token]);
  const cookie = login.headers['Set-Cookie'].split(';')[0];
  const published = await post('workflow.publish', [publish], cookie);
  assert.equal(published.statusCode, 200);
  assert.equal(JSON.parse(published.body).data.publishedVersion, 1);
});

test('the runtime encodes old option values and supports an explicit mobile return', async () => {
  const { call, write, prepare } = fixture();
  await prepare();
  const sampleId = 'sample-1';
  const complete = (expectedRevision: number, nodeId: string, extra = {}) =>
    write('complete', { sampleId, expectedRevision, nodeId, runtime: true, ...extra });
  assert.equal((await complete(1, 'pricing')).ok, true);
  const meeting = (await call('getRuntime', { sampleId })).data;
  assert.equal(meeting?.tasks[0].form?.fields[0].options?.[0].value, 'option-1');
  assert.equal((await complete(2, 'meeting', { formId: 'meeting-form', values: { field_1: 'option-1' } })).ok, true);
  const keep = (await call('getRuntime', { sampleId })).data;
  assert.equal(keep?.currentNodeId, 'keep');
  assert.equal(keep?.tasks[0].actions[0].value, 'return-recall');
  assert.equal((await complete(3, 'keep', { selectedAction: 'return-recall', reason: '需要复议' })).ok, true);
  assert.equal((await call('getRuntime', { sampleId })).data?.currentNodeId, 'meeting');
});
