const test = require('node:test');
const assert = require('node:assert/strict');

const scopeA = 'a'.repeat(64);
const scopeB = 'b'.repeat(64);
const receive = { id: 'receipt', title: '登记收样', operationId: 'receipt-once', form: { id: 'received-form' } };
const alternative = { id: 'alternative', title: '实收记录', operationId: 'receipt-once', form: { id: 'alternative-form' } };
const stock = { id: 'stock', title: '确认入库', operationId: 'stock-once', form: { id: 'stock-form' } };

type Operation = { operationId: string; requestId: string; [key: string]: unknown };
type DetailPage = {
  data: {
    sample: { onsiteProgress: { phase: string } };
    onsiteRuntime: { releaseTag: string; actions: unknown[]; phase: string; scope: string };
    onsiteActionId: string; onsiteShelfIndex: number; onsiteViewGeneration: number;
    onsiteBusy: boolean; onsiteRetry: boolean; flowBusy: boolean;
  };
  onLoad(options: { id: string }): void;
  onShow(): Promise<void>;
  onHide(): void;
  refresh(): Promise<void>;
  changeTab(event: unknown): void;
  selectOnsiteAction(event: unknown): void;
  selectOnsiteShelf(event: unknown): void;
  submitOnsiteAction(event: unknown): Promise<void>;
  retryOnsiteAction(): Promise<void>;
  submitWorkflowTask(event: unknown): Promise<void>;
  loadFlowProgress(): Promise<void>;
};

function deferred() {
  let resolve: (value: unknown) => void = () => {};
  const promise = new Promise<unknown>((done) => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const state = { scope: scopeA, role: 'admin', revision: 1, actions: [receive], phase: 'awaitingReceipt', onsite: true };
  let reads = 0;
  const storage = new Map<string, unknown>();
  const globals = globalThis as unknown as Record<string, unknown>;
  globals.wx = {
    getStorageSync: (key: string) => structuredClone(storage.get(key)),
    setStorageSync: (key: string, value: unknown) => storage.set(key, structuredClone(value)),
    removeStorageSync: (key: string) => storage.delete(key),
    showToast() {},
    navigateTo() {},
  };
  const api: {
    getSample: () => Promise<unknown>; getOnsiteRuntime: () => Promise<unknown>;
    getWorkflowRuntime?: () => Promise<unknown>; completeWorkflow?: () => Promise<unknown>;
    applyOnsiteAction?: (operation: Operation) => Promise<unknown>;
    getOnsiteActionResult?: (query: Operation) => Promise<unknown>;
  } = {
    async getSample() {
      reads += 1;
      return {
        sample: { id: 'batch-1', code: 'S-1', status: 'onsite', deliveryMode: 'onsite', submitterId: 'submitter',
          canEdit: true, quantity: 3, ...(state.onsite ? { onsiteProgress: { phase: state.phase } } : {}) },
        user: { role: state.role, id: 'viewer' }, detailScope: state.scope,
      };
    },
    async getOnsiteRuntime() {
      return { scope: state.scope, revision: state.revision, actions: state.actions, phase: state.phase, releaseTag: 'v1' };
    },
  };
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api');
  require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: api } as unknown as NodeModule;
  const pagePath = require.resolve('../apps/miniprogram/pages/sample-detail/index');
  function makePage() {
    let definition: DetailPage | undefined;
    globals.Page = (value: DetailPage) => { definition = value; };
    delete require.cache[pagePath];
    require(pagePath);
    if (!definition) throw new Error('page definition was not registered');
    const result = { ...definition, data: structuredClone(definition.data),
      setData(next: Record<string, unknown>) { Object.assign(this.data, next); } };
    result.onLoad({ id: 'batch-1' });
    return result;
  }
  function event(action = receive, values: Record<string, unknown> = { receivedQuantity: 3 }) {
    return { currentTarget: { dataset: { id: action.id } }, detail: { formId: action.form.id, values, attachments: [] } };
  }
  return { api, state, makePage, event, storage, reads: () => reads };
}

test('current viewers can read onsite progress without falling through to the legacy submitter gate', async () => {
  const h = harness();
  h.state.role = 'buyer';
  h.state.actions = [];
  h.api.getWorkflowRuntime = async () => assert.fail('a bound onsite batch must not read legacy workflow');
  const page = h.makePage();
  await page.onShow();
  page.changeTab({ currentTarget: { dataset: { tab: 'receipt' } } });
  assert.equal(page.data.onsiteRuntime.releaseTag, 'v1');
  assert.deepEqual(page.data.onsiteRuntime.actions, []);
});

test('each onsite action uses its own form and a successful write refreshes actual batch state', async () => {
  const h = harness();
  h.state.actions = [receive, alternative];
  const sent: unknown[] = [];
  h.api.applyOnsiteAction = async (command) => {
    sent.push(command);
    h.state.actions = [stock];
    h.state.phase = 'awaitingStock';
    h.state.revision = 2;
    return { status: 'applied', operationId: command.operationId };
  };
  const page = h.makePage();
  await page.onShow();
  page.selectOnsiteAction(h.event(alternative));
  await page.submitOnsiteAction(h.event(receive));
  assert.deepEqual(sent, []);
  await page.submitOnsiteAction(h.event(alternative));
  const { requestId, ...sentBody } = sent[0] as Record<string, unknown>;
  assert.match(String(requestId), /^onsite-/);
  assert.deepEqual(sentBody, { sampleId: 'batch-1', actionId: alternative.id, operationId: alternative.operationId,
    expectedRevision: 1, values: { receivedQuantity: 3 }, scope: scopeA });
  assert.equal(h.reads(), 2);
  assert.equal(page.data.sample.onsiteProgress.phase, 'awaitingStock');
  assert.equal(page.data.onsiteActionId, stock.id);
  assert.equal(page.data.onsiteBusy, false);
  assert.equal(h.storage.size, 0);
});

test('a timed-out write blocks another submit and a reopened page checks its original receipt first', async () => {
  const h = harness();
  let original: Record<string, unknown> = {};
  let applies = 0;
  h.api.applyOnsiteAction = async (command) => { applies += 1; original = command; throw new Error('网络超时'); };
  const first = h.makePage();
  await first.onShow();
  await first.submitOnsiteAction(h.event());
  assert.equal(first.data.onsiteRetry, true);
  first.onHide();
  const reopened = h.makePage();
  await reopened.onShow();
  assert.equal(reopened.data.onsiteRetry, true);
  await reopened.submitOnsiteAction(h.event(receive, { receivedQuantity: 2 }));
  assert.equal(applies, 1);
  h.api.getOnsiteActionResult = async (query) => {
    assert.deepEqual(query, { sampleId: 'batch-1', operationId: receive.operationId, requestId: original.requestId, scope: scopeA });
    h.state.actions = [stock];
    h.state.phase = 'awaitingStock';
    h.state.revision = 2;
    return { status: 'replayed', operationId: receive.operationId };
  };
  await reopened.retryOnsiteAction();
  assert.equal(applies, 1);
  assert.equal(reopened.data.onsiteRetry, false);
  assert.equal(reopened.data.onsiteRuntime.phase, 'awaitingStock');
  assert.equal(h.storage.size, 0);
});

test('an absent receipt leads to a replay of the original command, with the same request id and values', async () => {
  const h = harness();
  const attempts: unknown[] = [];
  h.api.applyOnsiteAction = async (command) => {
    attempts.push(command);
    if (attempts.length === 1) throw new Error('网络超时');
    return { status: 'applied', operationId: command.operationId };
  };
  h.api.getOnsiteActionResult = async () => null;
  const page = h.makePage();
  await page.onShow();
  await page.submitOnsiteAction(h.event());
  await page.retryOnsiteAction();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[0], attempts[1]);
  assert.equal(h.storage.size, 0);
});

test('a delayed runtime response from another authorization scope cannot replace the current form', async () => {
  const h = harness();
  const late = deferred();
  const ordinary = h.api.getOnsiteRuntime;
  h.api.getOnsiteRuntime = () => {
    h.api.getOnsiteRuntime = ordinary;
    return late.promise;
  };
  const page = h.makePage();
  const first = page.onShow();
  await new Promise((done) => setImmediate(done));
  h.state.scope = scopeB;
  h.state.role = 'buyer';
  h.state.actions = [];
  await page.refresh();
  late.resolve({ scope: scopeA, revision: 1, actions: [receive] });
  await first;
  assert.equal(page.data.onsiteRuntime.scope, scopeB);
  assert.deepEqual(page.data.onsiteRuntime.actions, []);
  assert.equal(page.data.onsiteActionId, '');
});

test('legacy workflow submit releases its busy lock after a detail refresh', async () => {
  const h = harness();
  h.state.onsite = false;
  const response = deferred();
  h.api.getWorkflowRuntime = async () => ({ revision: 1, currentNodeId: 'legacy' });
  h.api.completeWorkflow = () => response.promise;
  const page = h.makePage();
  await page.onShow();
  page.changeTab({ currentTarget: { dataset: { tab: 'published' } } });
  await page.loadFlowProgress();
  const submit = page.submitWorkflowTask({ detail: { expectedRevision: 1, nodeId: 'legacy', values: {} } });
  assert.equal(page.data.flowBusy, true);
  await page.refresh();
  assert.equal(page.data.flowBusy, true);
  response.resolve({ replayed: false });
  await submit;
  assert.equal(page.data.flowBusy, false);
});

test('all authorised shelves are selectable and a refresh clears an old shelf selection and its events', async () => {
  const h = harness();
  const shelves = Array.from({ length: 32 }, (_, index) => ({ label: '库位说明'.repeat(32) + index, value: `shelf-${index}` }));
  const stocking = { ...stock, shelfOptions: shelves };
  h.state.actions = [stocking];
  h.state.phase = 'awaitingStock';
  const submitted: Operation[] = [];
  h.api.applyOnsiteAction = async (command) => {
    submitted.push(command);
    return { operationId: command.operationId, status: 'applied' };
  };
  const page = h.makePage();
  await page.onShow();
  const currentAction = page.data.onsiteRuntime.actions[0] as typeof stocking;
  assert.deepEqual(currentAction.shelfOptions.slice(1), shelves);
  await page.submitOnsiteAction(h.event(stocking, { stockQuantity: 3 }));
  assert.equal(submitted.length, 0);
  const pickLastShelf = (viewGeneration: number) => ({
    currentTarget: { dataset: { id: stock.id, viewGeneration } }, detail: { value: '32' },
  });
  const oldSelection = pickLastShelf(page.data.onsiteViewGeneration);
  page.selectOnsiteShelf(oldSelection);
  assert.equal(page.data.onsiteShelfIndex, 32);
  await page.refresh();
  page.selectOnsiteShelf(oldSelection);
  assert.equal(page.data.onsiteShelfIndex, 0);
  await page.submitOnsiteAction(h.event(stocking, { stockQuantity: 3 }));
  assert.equal(submitted.length, 0);
  page.selectOnsiteShelf(pickLastShelf(page.data.onsiteViewGeneration));
  await page.submitOnsiteAction(h.event(stocking, { stockQuantity: 3, shelfId: 'forged' }));
  assert.deepEqual(submitted[0].values, { stockQuantity: 3, shelfId: 'shelf-31' });
});
