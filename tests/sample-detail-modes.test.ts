const test = require('node:test');
const assert = require('node:assert/strict');

test('独立档案跳过旧流程，保留核验附件，切换账号后丢弃文件草稿', async (t: import('node:test').TestContext) => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api');
  const original = { wx: globals.wx, Page: globals.Page };
  const record = {
    id: 'a', enabled: true, rights: { basic: 2 }, fields: [], missing: [],
    files: { old: { name: '核验.jpg', mime: 'image/jpeg' } },
    history: [{ op: 'intakeCheck', actor: '库管', at: '2026-01-01T00:00:00', previous: [{ label: '核验附件', fileKey: 'old' }] }],
    revision: 1, version: 2, template: 3,
  };
  let uploads = 0;
  let preview: string[] = [];
  let select!: (result: { tempFiles: { name: string }[] }) => void;
  const unexpected = () => assert.fail('不应加载旧流程');
  const api = {
    getSample: async () => ({
      sample: { id: 'a', name: '样品', status: 'pending', deliveryMode: 'onsite', category: [] },
      user: { id: 'u' }, receipts: [], shelves: [], logs: [],
    }),
    workflowReady: unexpected, getWorkflowRuntime: unexpected, getOnsiteRuntime: unexpected,
    uploadFlowFile: async () => { uploads++; return 'new'; },
    callAction(action: string, [input]: { sampleId: string; attachmentKey?: string; dossier: { op: string } }[]) {
      assert.equal(action, 'workflow.currentNode');
      assert.equal(input.sampleId, 'a');
      assert.equal(input.dossier.op, 'detail');
      return input.attachmentKey === 'old' ? { url: 'https://example.invalid/history' } : record;
    },
  };
  require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: api } as unknown as NodeModule;
  t.after(() => {
    Object.assign(globals, original);
    delete require.cache[apiPath];
  });
  globals.wx = {
    showToast() {},
    chooseMedia({ success }: { success(result: object): void }) {
      success({ tempFiles: [{ tempFilePath: 'wxfile://album.png', size: 123 }] });
    },
    previewImage({ urls }: { urls: string[] }) { preview = urls; },
    chooseMessageFile({ success }: { success: typeof select }) { select = success; },
  };
  let page!: {
    data: { user: { id: string }; tab: string; activeGroup: unknown; primaryAction: unknown; decisionHistory: { previous: { file: string }[] }[] };
    onLoad(options: object): void;
    refresh(): Promise<void>;
    openHistoricalFile(event: object): Promise<void>;
    pickDossierFile(event: object): void;
    fileDraft: unknown;
    onHide(): void;
  };
  globals.Page = (definition: typeof page) => {
    page = Object.assign(definition, {
      setData(next: object) { Object.assign(page.data, next); },
      selectComponent: () => ({ resumeFile() {} }),
    });
  };
  require('../apps/miniprogram/pages/sample-detail/index');
  page.onLoad({ id: 'a', section: 'basic' });
  await page.refresh();
  assert.equal(page.data.tab, 'dossier');
  assert.equal(page.data.activeGroup, null);
  assert.equal(page.data.primaryAction, null);
  assert.deepEqual(page.data.decisionHistory, []);
  const pick = () => page.pickDossierFile({ detail: { type: 'file', draft: {}, names: {}, key: 'x' } });
  const result = { tempFiles: [{ name: '新文件' }] };
  pick();
  page.data.user.id = 'other';
  select(result);
  assert.equal(page.fileDraft, null);
  assert.equal(uploads, 0);
  pick();
  select(result);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads, 1);
  assert.equal(page.fileDraft, null);
  page.pickDossierFile({ detail: { type: 'image', draft: {}, names: {}, key: 'photo' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(uploads, 2);
  page.onLoad({ id: 'a', group: 'history', sub: '1' });
  await page.refresh();
  assert.equal(page.data.tab, 'history');
  assert.equal(page.data.decisionHistory[0].previous[0].file, '核验.jpg');
  await page.openHistoricalFile({ currentTarget: { dataset: { key: 'old' } } });
  assert.deepEqual(preview, ['https://example.invalid/history']);
  page.onHide();
  assert.deepEqual(page.data.decisionHistory, []);
});

test('独立档案使用真实资料完成度、批次字段和审计状态，并按确认版本归档', async (t: import('node:test').TestContext) => {
  const globals = globalThis as unknown as Record<string, unknown>;
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api');
  const original = { wx: globals.wx, Page: globals.Page, getCurrentPages: globals.getCurrentPages };
  const dossier = {
    id: 'sample-1', enabled: true, admin: false,
    rights: { basic: 2, pricing: 2 },
    fields: [{ key: 'name', group: 'basic' }, { key: 'quote', group: 'pricing' }],
    missing: ['quote'], values: { supplier: '真实供应商' }, decisions: {}, files: {}, history: [],
    revision: 3, version: 4, template: 2,
  };
  const detail = {
    sample: {
      id: 'sample-1', name: '真实样品', code: 'REAL-1', status: 'pending', version: 9,
      category: [], deliveryMode: 'courier', supplier: '真实供应商', canEdit: true, canReceive: true, canConfirm: true,
      receivedQuantity: 12, stockedQuantity: 10, pendingInboundQuantity: 2, stockQuantity: 8, stockByShelf: [],
    },
    user: { id: 'member-1', sampleExport: true }, auditAvailability: 'ready', receipts: [{
      id: 'receipt-full-id', code: 'REAL-BATCH', state: 'registered', quantity: 12, confirmedQuantity: 0,
      received_at: '2026-01-01 10:00', received_by: '库管', version: 1,
    }], shelves: [],
    logs: [{ id: 'log-1', action: 'sample.receipt.register', text: '登记收样', actor: '库管', time: '2026-01-01 10:00' }],
  };
  const routes: string[] = [];
  let archived = 0;
  const api = {
    getSample: async () => structuredClone(detail),
    hasPerm: () => true,
    workflowReady: () => false,
    callAction: async () => dossier,
    deleteSample: async (id: string) => { assert.equal(id, 'sample-1'); archived++; },
  };
  require.cache[apiPath] = { id: apiPath, filename: apiPath, loaded: true, exports: api } as unknown as NodeModule;
  t.after(() => {
    Object.assign(globals, original);
    delete require.cache[apiPath];
  });
  globals.getCurrentPages = () => [{}];
  globals.wx = {
    showToast() {}, setNavigationBarTitle() {},
    navigateTo({ url }: { url: string }) { routes.push(url); },
    reLaunch({ url }: { url: string }) { routes.push(url); },
  };
  type DetailPage = {
    data: {
      dossierProgress?: { label: string };
      dossierTodo: { group: string };
      receipts: { batchNumber: string; confirmedQuantity: number }[];
      quantityDisplay: { stocked: number; stock: number };
      logStatus: string;
      logError: string;
      hasMoreLogs: boolean;
      logs: { id: string }[];
      visibleLogs: { id: string }[];
      error?: string;
    };
    onLoad(options: object): void;
    refresh(): Promise<void>;
    filterLogs(event: object): void;
    openDossierTodo(): void;
    confirmReceipt(event: object): void;
    openProductCard(): void;
    openExport(): void;
    remove(): void;
    confirmAction(): Promise<void>;
  };
  let page!: DetailPage;
  globals.Page = (definition: DetailPage) => {
    page = Object.assign(definition, {
      data: structuredClone(definition.data),
      setData(next: object) { Object.assign(page.data, next); },
    });
  };
  delete require.cache[require.resolve('../apps/miniprogram/pages/sample-detail/index')];
  delete require.cache[require.resolve('../apps/miniprogram/services/dossier')];
  require('../apps/miniprogram/pages/sample-detail/index');
  page.onLoad({ id: 'sample-1' });
  await page.refresh();
  assert.equal(page.data.dossierProgress?.label, '已完善 1/2（仅计可见资料）', page.data.error);
  assert.equal(page.data.dossierTodo.group, 'pricing');
  assert.equal(page.data.receipts[0].batchNumber, 'REAL-BATCH');
  assert.equal(page.data.receipts[0].confirmedQuantity, 0);
  assert.equal(page.data.quantityDisplay.stocked, 10);
  assert.equal(page.data.quantityDisplay.stock, 8);
  assert.equal(page.data.logStatus, 'ready');
  page.filterLogs({ currentTarget: { dataset: { filter: 'document' } } });
  assert.deepEqual(page.data.visibleLogs, []);
  page.filterLogs({ currentTarget: { dataset: { filter: 'receive' } } });
  assert.deepEqual(page.data.visibleLogs.map((row: { id: string }) => row.id), ['log-1']);
  page.openDossierTodo();
  page.confirmReceipt({ currentTarget: { dataset: { id: 'receipt-full-id' } } });
  page.openProductCard();
  page.openExport();
  assert.deepEqual(routes, [
    '/pages/sample-detail/index?id=sample-1&section=pricing&sub=1',
    '/pages/sample-receive/index?id=sample-1&receiptId=receipt-full-id',
    '/pages/product-card/index?code=REAL-1&id=sample-1',
    '/pages/sample-export/index?scope=single&sampleId=sample-1',
  ]);
  page.remove();
  await page.confirmAction();
  assert.equal(archived, 1);
  assert.equal(routes.at(-1), '/pages/samples/index');

  page.onLoad({ id: 'sample-1', group: 'history', sub: '1' });
  detail.logs = Array.from({ length: 100 }, (_, index) => ({
    id: 'log-' + index, action: 'sample.receipt.register', text: '登记收样', actor: '库管', time: '2026-01-01 10:00',
  }));
  await page.refresh();
  assert.equal(page.data.logStatus, 'ready');
  assert.equal(page.data.hasMoreLogs, true);
  api.hasPerm = (code: string) => code !== 'audit:log:view';
  await page.refresh();
  assert.equal(page.data.logStatus, 'denied');
  assert.deepEqual(page.data.logs, []);
  detail.auditAvailability = 'unsupported';
  api.hasPerm = () => true;
  await page.refresh();
  assert.equal(page.data.logStatus, 'unsupported');
  api.getSample = async () => { throw new Error('审计读取失败'); };
  await page.refresh();
  assert.equal(page.data.logStatus, 'error');
  assert.equal(page.data.logError, '审计读取失败');
  assert.deepEqual(page.data.logs, []);
});
