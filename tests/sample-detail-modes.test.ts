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
