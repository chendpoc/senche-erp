import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const require = createRequire(import.meta.url);
const runtime = globalThis as unknown as { wx?: {
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
  removeStorageSync(key: string): void;
} };

test('local simulator fixture opens the sample and records a single approval across re-entry', async (t) => {
  const project = mkdtempSync(join(tmpdir(), 'senche-preview-fixture-'));
  const root = join(import.meta.dirname, '..');
  const services = join(project, 'services');
  const warehouse = join(project, 'cloudfunctions/sencheWarehouse');
  mkdirSync(services, { recursive: true });
  mkdirSync(warehouse, { recursive: true });
  cpSync(join(root, 'services/mock-api.js'), join(services, 'mock-api.js'));
  cpSync(join(root, 'cloudfunctions/sencheWarehouse/warehouse.js'), join(warehouse, 'warehouse.js'));
  const source = readFileSync(join(root, 'scripts/simulator-preview/warehouse-api.cts'), 'utf8');
  writeFileSync(join(services, 'warehouse-api.js'), stripTypeScriptTypes(source));
  const storage = new Map<string, unknown>();
  const oldWx = runtime.wx;
  runtime.wx = { getStorageSync: (key) => storage.get(key) ?? '', setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: (key) => storage.delete(key) };
  t.after(() => { runtime.wx = oldWx; rmSync(project, { recursive: true, force: true }); });

  const apiPath = join(services, 'warehouse-api.js');
  const api = require(apiPath);
  const sampleId = 'sample-1';
  const snapshot = await api.getSnapshot();
  const detail = await api.getSample(sampleId);
  assert.equal(snapshot.user.id, 'buyer-lin');
  assert.equal(snapshot.samples.find((sample: { id: string }) => sample.id === sampleId).name, detail.sample.name);
  assert.equal(detail.sample.name, '轻量随行保温杯 · 审核演示');
  assert.equal(snapshot.types.find((type: { id: string }) => type.id === detail.sample.typeId).name, detail.sample.name);
  assert.equal(snapshot.types.filter((type: { name: string }) => type.name.includes('审核演示')).length, 1);
  assert.equal(await api.getWorkflowRuntime('sample-2'), null);
  assert.deepEqual(await api.getWorkflowDatasetRows(sampleId), []);
  await assert.rejects(() => api.getWorkflowDatasetRows('missing'));
  const pending = await api.getWorkflowRuntime(sampleId);
  assert.equal(pending.tasks[0].kind, 'approval');
  assert.equal(pending.nodes[0].at, '');

  const command = { sampleId, nodeId: pending.currentNodeId, expectedRevision: pending.revision,
    requestId: 'flow-approval-first', formId: '', values: {} };
  await api.switchUser('admin');
  assert.deepEqual((await api.getWorkflowRuntime(sampleId)).tasks, []);
  await assert.rejects(() => api.completeWorkflow(command), { code: 'WORKFLOW_ACCESS' });
  await api.switchUser('buyer-lin');

  const [winner, other] = await Promise.allSettled([
    api.completeWorkflow(command), api.completeWorkflow({ ...command, requestId: 'flow-approval-other' }),
  ]);
  assert.deepEqual(winner, { status: 'fulfilled', value: { revision: 2, replayed: false } });
  assert.equal(other.status, 'rejected');
  assert.equal(other.reason.code, 'WORKFLOW_CONFLICT');
  assert.deepEqual(await api.completeWorkflow(command), { revision: 2, replayed: true });

  const completed = await api.getWorkflowRuntime(sampleId);
  delete require.cache[apiPath];
  const reopened = await require(apiPath).getWorkflowRuntime(sampleId);
  assert.deepEqual(reopened, completed);
  assert.deepEqual(completed.tasks, []);
  assert.equal(completed.nodes.filter((node: { approverName?: string }) => node.approverName === '张三').length, 1);
  assert.ok(Number.isFinite(Date.parse(completed.nodes[0].at)));
  await assert.rejects(() => api.reset(), /仅管理员/);
  assert.deepEqual(await api.getWorkflowRuntime(sampleId), completed);
  await api.switchUser('admin');
  await api.reset();
  await api.switchUser('buyer-lin');
  assert.deepEqual(await api.getWorkflowRuntime(sampleId), pending);
});
