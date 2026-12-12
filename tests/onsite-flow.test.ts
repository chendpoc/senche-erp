import { productionTarget } from '../packages/constants/src/target.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createDefaultOnsiteRelease, onsiteFormForShelves, parseOnsiteActionValues, parseOnsiteRelease } from '../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';
import { createOnsiteReleaseService } from '../cloudfunctions/sencheWarehouse/onsite-release.ts';
import { parseSchema } from '../packages/utils/src/form-schema.ts';

const require = createRequire(import.meta.url);
const { APP_ID, WORKSPACE_ID, createHandler } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { phoneAdmission } = require('../cloudfunctions/sencheWarehouse/membership.js');
const { admitFixtureMembers, admittedFixtureDocument } = require('../scripts/demo/phone-fixture.cts');
const admin = 'openid-admin-0000000000000000';
const operator = 'openid-operator-000000000000';
const buyer = 'openid-buyer-0000000000000000';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const fields = { name: '现场测试杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 3, deliveryMode: 'onsite', images: [] };
type Response = { ok: boolean; code?: string; message?: string; data?: unknown };
type Credentials = { token: string };
type Release = { releaseId: string; releaseTag: string };
type Draft = { draftId: string; draftVersionId: string };
type Created = { id: string; typeId: string; releaseId: string };
type Runtime = { scope: string; revision: number; actions: { id: string; operationId: string; form: { title: string };
  shelfOptions?: { label: string; value: string }[] }[] };
type Receipt = { status: string; quantity: number };
type PersistedBatch = { id: string; deleted: boolean; onsiteWorkflow?: { receipt?: unknown } };
type WarehouseData = { members: Record<string, string>; state: { samples: PersistedBatch[]; units: unknown[] } };
type BatchView = { sample: { onsiteWorkflow?: unknown; onsiteProgress: { phase: string; stockedQuantity: number } } };

function fixture() {
  let doc = admittedFixtureDocument(admin);
  let version = 0;
  let catalog: { revision: number; [key: string]: unknown } | null = null;
  const files = new Map<string, string>();
  let unavailable = false;
  let gate: { reached: () => void; release: Promise<void> } | undefined;
  async function commit(revision: number, payload: string) {
    if (gate && (JSON.parse(payload) as WarehouseData).state.samples.some(sample => sample.onsiteWorkflow?.receipt)) {
      const pending = gate;
      gate = undefined;
      pending.reached();
      await pending.release;
    }
    if (revision !== doc.revision) return false;
    doc = { revision: revision + 1, payload: admitFixtureMembers(payload) };
    return true;
  }
  const release = createOnsiteReleaseService({
    parseRelease: parseOnsiteRelease, phoneAdmission, readWarehouse: async () => structuredClone(doc), commitWarehouse: commit,
    objects: {
      async write(key: string, contents: string) { const id = String(++version); files.set(`${key}/${id}`, contents); return id; },
      async read(key: string, id: string) { return unavailable ? null : files.get(`${key}/${id}`); },
    },
    catalog: {
      async read() { return structuredClone(catalog); },
      async commit(_workspace: string, revision: number, value: Record<string, unknown>) {
        if ((catalog?.revision ?? 0) !== revision) return false;
        catalog = { ...structuredClone(value), revision: revision + 1 };
        return true;
      },
    },
  });
  const handle = createHandler({
    env: { SENCHE_ADMIN_URL: productionTarget.adminUrl }, allowLegacyEnrollment: true,
    read: async () => structuredClone(doc), commit,
    onsite: { loadRelease: release.loadRelease, formForShelves: onsiteFormForShelves, parseActionValues: parseOnsiteActionValues },
    publishOnsite: ({ action, input, credential }: { action: string; input: unknown; credential: string }) =>
      release.manage(WORKSPACE_ID, action, input, credential),
  });
  const call = (openid: string, action: string, ...args: unknown[]): Promise<Response> =>
    handle({ action, args }, { OPENID: openid, APPID: APP_ID, ENV: 'isolated-test-env' });
  const web = (credential: string, action: string, ...args: unknown[]): Promise<Response> =>
    handle({ action, args }, { APPID: APP_ID, ENV: 'isolated-test-env' }, { credential });
  const read = (): WarehouseData => JSON.parse(doc.payload);
  const scope = (openid: string) => ({ id: WORKSPACE_ID, memberId: read().members[sha256(openid)], accountId: sha256(openid) });
  async function signIn() {
    await success(call(admin, 'getSnapshot'));
    const code = await success<Credentials>(call(admin, 'issueWebLogin'));
    return (await success<Credentials>(web(code.token, 'webLogin'))).token;
  }
  async function publish(credential: string, tag: string, name: string) {
    const definition = createDefaultOnsiteRelease();
    definition.actions[0].form.title = name;
    const draft = await success<Draft>(web(credential, 'onsite.saveDraft', { definition }));
    return success<Release>(web(credential, 'onsite.publish', { ...draft, releaseTag: tag, requestId: 'onsite-publish-' + tag }));
  }
  return { call, web, read, scope, signIn, publish, currentRevision: () => doc.revision,
    offline(value: boolean) { unavailable = value; },
    pauseReceipt() {
      const reached = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      gate = { reached: reached.resolve, release: release.promise };
      return { reached: reached.promise, resume: release.resolve };
    },
  };
}

async function success<T = unknown>(pending: Promise<Response>): Promise<T> {
  const result = await pending;
  assert.equal(result.ok, true, result.message);
  return result.data as T;
}

test('approved release through warehouse API keeps original batch and version and books an onsite batch once', async () => {
  const f = fixture();
  const credential = await f.signIn();
  await success(f.call(admin, 'addUser', { name: '验收管理员', role: 'admin', openId: operator }));
  await success(f.call(admin, 'addUser', { name: '验收买手', role: 'buyer', openId: buyer }));
  const first = await f.publish(credential, 'v1', 'v1 收样');
  await success(f.web(credential, 'onsite.activate', { releaseId: first.releaseId, expectedRevision: 0, requestId: 'onsite-activate-v1' }));
  const createA = () => f.call(buyer, 'saveSample', fields, '', 'onsite-batch-create-A', { intent: 'createNew', scope: f.scope(buyer) });
  const a = await success<Created>(createA());
  const qrA = await success(f.call(admin, 'getOrCreateSampleQr', a.id));
  assert.equal(a.releaseId, first.releaseId);
  const second = await f.publish(credential, 'v2', 'v2 收样');
  await success(f.web(credential, 'onsite.activate', { releaseId: second.releaseId, expectedRevision: 1, requestId: 'onsite-activate-v2' }));
  f.offline(true);
  const replay = await success<Created>(createA());
  assert.equal(replay.id, a.id);
  assert.equal(replay.releaseId, first.releaseId);
  const readBack = await success<Created>(f.call(buyer, 'getCreateRequestResult', 'onsite-batch-create-A', f.scope(buyer)));
  assert.equal(readBack.releaseId, first.releaseId);
  f.offline(false);
  assert.deepEqual(await success(f.call(admin, 'getOrCreateSampleQr', a.id)), qrA);
  const b = await success<Created>(f.call(admin, 'saveSample', { ...fields, typeId: a.typeId }, '', 'onsite-batch-create-B',
    { intent: 'useExisting', scope: f.scope(admin) }));
  assert.notEqual(b.id, a.id);
  assert.equal(b.releaseId, second.releaseId);
  assert.notDeepEqual(await success(f.call(admin, 'getOrCreateSampleQr', b.id)), qrA);

  const aRuntime = await success<Runtime>(f.call(admin, 'onsite.getRuntime', { sampleId: a.id }));
  const bRuntime = await success<Runtime>(f.call(admin, 'onsite.getRuntime', { sampleId: b.id }));
  assert.equal(aRuntime.actions[0].form.title, 'v1 收样');
  assert.equal(bRuntime.actions[0].form.title, 'v2 收样');
  const buyerRuntime = await success<Runtime>(f.call(buyer, 'onsite.getRuntime', { sampleId: a.id }));
  assert.deepEqual(buyerRuntime.actions, []);
  const command = (sampleId: string, runtime: Runtime, requestId: string, values: object) => ({ sampleId, scope: runtime.scope,
    expectedRevision: runtime.revision, actionId: runtime.actions[0].id, operationId: runtime.actions[0].operationId, requestId, values });
  const receiving = { receivedQuantity: 3, receiptDecision: 'verified' };
  const aReceipt = command(a.id, aRuntime, 'onsite-a-receipt-1', receiving);
  assert.equal((await f.call(buyer, 'onsite.apply', { ...aReceipt, scope: buyerRuntime.scope })).code, 'ONSITE_ACCESS');
  assert.equal((await f.call(admin, 'onsite.apply', { ...aReceipt, scope: buyerRuntime.scope })).code, 'SCOPE');
  await success(f.call(admin, 'onsite.apply', aReceipt));
  await success(f.call(admin, 'onsite.apply', command(b.id, bRuntime, 'onsite-b-receipt-1', receiving)));
  assert.equal(f.read().state.units.length, 0);

  for (let index = 0; index < 25; index += 1) {
    await success(f.call(admin, 'maintainShelf', { operation: 'add', name: `现场长货位-${index}-` + '区'.repeat(88) }));
  }
  const stockAdmin = await success<Runtime>(f.call(admin, 'onsite.getRuntime', { sampleId: b.id }));
  const stockOther = await success<Runtime>(f.call(operator, 'onsite.getRuntime', { sampleId: b.id }));
  const { shelfOptions, form } = stockAdmin.actions[0];
  assert.ok(shelfOptions && shelfOptions.length > 24);
  assert.ok(shelfOptions.at(-1)!.label.length > 80);
  assert.ok(parseSchema(form).fields.every(field => field.key !== 'shelfId'));
  const values = { stockQuantity: 3, shelfId: shelfOptions.at(-1)!.value };
  const stock = command(b.id, stockAdmin, 'onsite-stock-admin-1', values);
  const results = await Promise.all([success<Receipt>(f.call(admin, 'onsite.apply', stock)),
    success<Receipt>(f.call(operator, 'onsite.apply', command(b.id, stockOther, 'onsite-stock-other-1', values)))]);
  assert.deepEqual(results.map(result => result.status).sort(), ['alreadyApplied', 'applied']);
  assert.equal(f.read().state.units.length, 3);
  const revision = f.currentRevision();
  const known = await success<Receipt>(f.call(admin, 'onsite.getResult', { sampleId: b.id, operationId: stock.operationId, requestId: stock.requestId, scope: stock.scope }));
  assert.equal(known.quantity, 3);
  assert.equal(f.currentRevision(), revision);
  const aView = (await success<BatchView>(f.call(admin, 'getSample', a.id))).sample;
  const bView = (await success<BatchView>(f.call(admin, 'getSample', b.id))).sample;
  assert.equal(aView.onsiteProgress.phase, 'awaitingStock');
  assert.equal(bView.onsiteProgress.phase, 'stocked');
  assert.equal(bView.onsiteProgress.stockedQuantity, 3);
  assert.equal(bView.onsiteWorkflow, undefined);
});

test('a receipt cannot commit after an archive wins the warehouse compare-and-swap', async () => {
  const f = fixture();
  const credential = await f.signIn();
  const published = await f.publish(credential, 'race', '收样');
  await success(f.web(credential, 'onsite.activate', { releaseId: published.releaseId, expectedRevision: 0, requestId: 'onsite-activate-race' }));
  const sample = await success<Created>(f.call(admin, 'saveSample', fields, '', 'onsite-archive-race-1', { intent: 'createNew', scope: f.scope(admin) }));
  const runtime = await success<Runtime>(f.call(admin, 'onsite.getRuntime', { sampleId: sample.id }));
  const gate = f.pauseReceipt();
  const pending = f.call(admin, 'onsite.apply', { sampleId: sample.id, scope: runtime.scope, expectedRevision: runtime.revision,
    actionId: runtime.actions[0].id, operationId: runtime.actions[0].operationId, requestId: 'onsite-receipt-race-1',
    values: { receivedQuantity: 3, receiptDecision: 'verified' } });
  await gate.reached;
  try { await success(f.call(admin, 'deleteSample', sample.id)); }
  finally { gate.resume(); }
  assert.equal((await pending).ok, false);
  const stored = f.read().state.samples.find(row => row.id === sample.id);
  assert.ok(stored?.onsiteWorkflow);
  assert.equal(stored.deleted, true);
  assert.equal(stored.onsiteWorkflow.receipt, undefined);
  assert.equal(f.read().state.units.length, 0);
});

test('publishing retries preserve the immutable tag and unavailable objects leave the active pointer alone', async () => {
  const f = fixture();
  const credential = await f.signIn();
  const draft = await success<Draft>(f.web(credential, 'onsite.saveDraft', { definition: createDefaultOnsiteRelease() }));
  const input = { ...draft, releaseTag: 'stable', requestId: 'onsite-publish-stable' };
  const first = await success<Release>(f.web(credential, 'onsite.publish', input));
  f.offline(true);
  assert.deepEqual(await success(f.web(credential, 'onsite.publish', input)), first);
  assert.equal((await f.web(credential, 'onsite.publish', { ...input, releaseTag: 'other' })).code, 'ONSITE_CONFLICT');
  const revision = f.currentRevision();
  const activate = { releaseId: first.releaseId, expectedRevision: 0, requestId: 'onsite-activate-stable' };
  assert.equal((await f.web(credential, 'onsite.activate', activate)).code, 'ONSITE_SETUP');
  assert.equal(f.currentRevision(), revision);
  f.offline(false);
  assert.equal((await f.web(credential, 'onsite.publish', { ...input, requestId: 'onsite-publish-duplicate' })).code, 'ONSITE_CONFLICT');
  await success(f.web(credential, 'onsite.activate', activate));
  await success(f.web(credential, 'onsite.activate', activate));
  assert.equal(f.currentRevision(), revision + 1);
  const current = await success<{ activeReleaseId: string }>(f.web(credential, 'onsite.listReleases'));
  assert.equal(current.activeReleaseId, first.releaseId);
});
