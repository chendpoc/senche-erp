const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../apps/miniprogram/services/warehouse-api');
const pagePath = require.resolve('../apps/miniprogram/pages/sample-export/index.ts');

function page(t, start = {}) {
  const files = new Map();
  const snapshot = {
    user: { active: true, role: 'admin', sampleExport: true },
    workspace: { id: 'demo', memberId: 'member-1', accountId: 'account-1' },
    users: [],
    shelves: [],
    exportFilterOptions: { owners: [], shelves: [] },
    categories: [],
    categoryNodes: [{ id: 'nested', path: ['衣服', '居家', '棉布'] }],
  };
  const result = { total: 13, preview: [], limit: 500, revision: 4, previewToken: 'authenticated-preview' };
  const file = { bytes: 3, count: 13, revision: 4, base64: 'eGxz', fileName: '样品台账_20261123104218.xlsx' };
  let opened = '',
    captured;
  const calls = [];
  t.mock.method(api, 'getSnapshot', async () => snapshot);
  t.mock.method(api, 'sampleExportOptions', async () => ({
    categories: snapshot.categoryNodes.map(node => ({ id: node.id, name: node.path.join(' / ') })),
    owners: [], shelves: [], blind: false,
  }));
  t.mock.method(api, 'previewSampleExport', async (query) => {
    calls.push(query);
    return result;
  });
  t.mock.method(api, 'exportSamplesXlsx', async (...args) => {
    calls.push(args);
    return file;
  });
  const fs = {
    accessSync() {},
    readdirSync() {
      return [...files.keys()].map((k) => k.split('/').pop());
    },
    statSync(path) {
      return { size: files.get(path)?.length, lastModifiedTime: Date.now() };
    },
    writeFileSync(path, content, encoding) {
      files.set(path, Buffer.from(content, encoding));
    },
  };
  global.wx = {
    env: { USER_DATA_PATH: '/private' },
    getFileSystemManager: () => fs,
    openDocument(options) {
      opened = options.filePath;
      options.success();
    },
  };
  global.Page = (value) => {
    captured = value;
  };
  delete require.cache[pagePath];
  require(pagePath);
  t.after(() => {
    delete global.wx;
    delete global.Page;
    delete require.cache[pagePath];
  });
  const ui = {
    ...captured,
    data: structuredClone(captured.data),
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  ui.onLoad(start);
  return { ui, snapshot, files, calls, result, opened: () => opened };
}

test('export route previews an exact selected category, then saves the complete workbook under the confirmed account', async (t) => {
  const { ui, files, calls, opened } = page(t);
  await ui.onShow();
  assert.equal(ui.data.categories[1].name, '衣服 / 居家 / 棉布');
  ui.category({ detail: { value: '1' } });
  await ui.previewRows();
  assert.equal(calls[0].categoryId, 'nested');
  ui.search({ detail: { value: '棉' } });
  assert.equal(ui.data.preview, null);
  await ui.previewRows();
  const id = ui.data.requestId;
  await ui.download();
  assert.equal(calls[2][1], 'authenticated-preview');
  assert.equal(calls[2][2], id);
  assert.match(
    opened(),
    /^\/private\/senche-sample-exports\/demo\.member-1\.account-1\/样品台账_\d{14}_export-/
  );
  assert.equal(files.size, 1);
  assert.equal(ui.data.notice, '已打开工作簿');
});

test('single route, credential changes and stale previews cannot leak a local workbook', async (t) => {
  const { ui, snapshot, files, calls } = page(t, { id: 's1' });
  await ui.onShow();
  await ui.previewRows();
  assert.equal(calls[0].scope, 'single');
  assert.equal(calls[0].sampleId, 's1');
  snapshot.workspace.accountId = 'another-user';
  await ui.download();
  assert.equal(ui.data.allowed, false);
  assert.equal(ui.data.preview, null);
  assert.equal(files.size, 0);
  snapshot.user.sampleExport = false;
  await ui.onShow();
  assert.equal(ui.data.allowed, false);
});

test('page keeps a retry id on local open failure and invalidates it on a stale server response', async (t) => {
  const { ui } = page(t);
  await ui.onShow();
  ui.scope({ currentTarget: { dataset: { value: 'all' } } });
  await ui.previewRows();
  const id = ui.data.requestId;
  global.wx.openDocument = (options) => options.fail();
  await ui.download();
  assert.match(ui.data.error, /微信未能打开/);
  assert.equal(ui.data.requestId, id);
  t.mock.method(api, 'exportSamplesXlsx', async () => {
    throw Object.assign(new Error('版本已变'), { code: 'EXPORT_STALE' });
  });
  await ui.download();
  assert.equal(ui.data.preview, null);
  assert.equal(ui.data.requestId, '');
});

test('RBAC template download binds the selected sample and discards a link returned after leaving the page', async t => {
  const { ui, snapshot } = page(t, { id:'sample-a' });
  snapshot.permissions=['excel:template:download'];
  const calls=[];
  let finish;
  t.mock.method(api,'flowRequest',async(action,input)=>{
    calls.push([action,input]);
    if(action==='excel.listTemplates')return {rows:[{id:'food',name:'食品 BOM',layout_type:'structured_form',mode:'batch_update',target_node_key:'N6A_BUYER_DETAIL',fields:{node_keys:['N6B_PRICING_BOM']}}],hasMore:false};
    return new Promise(resolve=>{finish=resolve;});
  });
  await ui.onShow();
  assert.equal(calls[0][1].sampleId, 'sample-a');
  assert.equal(ui.data.templates[0].id,'food');
  assert.equal(ui.data.ledgerAllowed,false);
  await ui.previewRows();
  assert.equal(ui.data.preview,null);
  assert.deepEqual(ui.data.templateNodes.map(n => n.id), ['N6A_BUYER_DETAIL','N6B_PRICING_BOM']);
  ui.chooseTemplateNode({detail:{value:1}});
  const pending=ui.generateTemplate();
  assert.deepEqual(calls.at(-1),['excel.exportTemplate',{templateId:'food',sampleIds:['sample-a'],nodeKey:'N6B_PRICING_BOM'}]);
  ui.onHide();
  finish({url:'https://example.invalid/private-sheet.xlsx'});
  await pending;
  assert.equal(ui.data.templateLink,'');
  assert.equal(ui.data.allowed,false);
});

test('an import-only member retries the same native file and keeps the submission key', async t => {
  const { ui, snapshot } = page(t);
  snapshot.permissions = ['sample:import:xlsx'];
  delete snapshot.user.active;
  t.mock.method(api, 'currentUser', () => ({ id: 'member-1' }));
  const source = { fileId: 'cloud://storage/workbook.xlsx', ticket: 'upload-ticket' };
  const upload = t.mock.method(api, 'uploadImportWorkbook', async () => source);
  let losePreview = true;
  let loseCommit = true;
  const call = t.mock.method(api, 'call', async (path) => {
    if (path === 'excel/preview') {
      if (losePreview) {
        losePreview = false;
        throw Object.assign(new Error('网络中断'), { status: 503 });
      }
      return { jobId: 'job-1', total: 1, passed: 1, failed: 0, rows: [] };
    }
    if (loseCommit) {
      loseCommit = false;
      throw Object.assign(new Error('网络中断'), { status: 503 });
    }
    return { jobId: 'job-1', status: 'committed', committed: 1, failed: 0 };
  });
  global.wx.chooseMessageFile = ({ success }) => success({
    tempFiles: [{ path: '/tmp/import.xlsx', name: 'import.xlsx' }],
  });
  await ui.onShow();
  assert.equal(ui.data.ledgerAllowed, false);
  assert.equal(ui.data.importAllowed, true);
  ui.chooseImportFile();
  await ui.previewImport();
  await ui.previewImport();
  assert.deepEqual(upload.mock.calls.map(({ arguments: args }) => args), [['/tmp/import.xlsx', 'member-1']]);
  const [firstPreview, retryPreview] = call.mock.calls;
  assert.deepEqual(firstPreview.arguments, retryPreview.arguments);
  assert.deepEqual(retryPreview.arguments[1].body, source);
  await ui.commitImport();
  assert.equal(ui.data.importCommitPending, true);
  await ui.commitImport();
  assert.equal(ui.data.importResult.committed, 1);
  const [, , firstCommit, retryCommit] = call.mock.calls;
  assert.deepEqual(firstCommit.arguments, retryCommit.arguments);
  assert.deepEqual(retryCommit.arguments[1].body, { jobId: 'job-1', commitMode: 'atomic' });
});

test('export accepts the native principal shape, while an explicitly inactive user cannot import or export', async t => {
  const { ui, snapshot } = page(t);
  delete snapshot.user.active;
  snapshot.permissions = ['sample:export:xlsx', 'sample:import:xlsx'];
  t.mock.method(api, 'flowRequest', async () => ({ rows: [], hasMore: false }));
  await ui.onShow();
  assert.equal(ui.data.ledgerAllowed, true);
  assert.equal(ui.data.importAllowed, true);
  snapshot.user.active = false;
  await ui.onShow();
  assert.equal(ui.data.allowed, false);
  assert.equal(ui.data.importAllowed, false);
});

test('template failure and retry keep ledger preview usable and respect frozen node names', async t => {
  const { ui, snapshot } = page(t);
  snapshot.permissions = ['sample:export:xlsx', 'excel:template:download'];
  let fail = true;
  t.mock.method(api, 'flowRequest', async (action, input) => {
    assert.equal(action, 'excel.listTemplates');
    assert.equal(input.pageSize, 100);
    if (fail) throw new Error('CLOUD_FUNCTION_ERROR');
    return {
      rows: [
        {
          id: 'a',
          layout_type: 'list_table',
          target_node_key: 'N1',
          fields: { node_keys: ['N2'] },
          node_names: { N1: '提报', N2: '收样' },
        },
        { id: 'b', enabled: false },
      ],
      hasMore: false,
    };
  });
  await ui.onShow();
  assert.equal(ui.data.templateError, '模板暂时无法加载，请重试');
  assert.equal(ui.data.error, '');
  assert.equal(ui.data.ledgerAllowed, true);
  await ui.previewRows();
  const preview = ui.data.preview;
  assert.ok(preview);
  fail = false;
  await ui.loadTemplates();
  assert.equal(ui.data.preview, preview);
  assert.equal(ui.data.templateError, '');
  assert.equal(ui.data.templates.length, 1);
  assert.deepEqual(
    ui.data.templateNodes.map(n => n.name),
    ['提报', '收样'],
  );
});

test('template results cannot return to the page after it becomes hidden', async t => {
  const { ui, snapshot } = page(t);
  snapshot.permissions = ['excel:template:download'];
  const { promise, resolve } = Promise.withResolvers();
  t.mock.method(api, 'flowRequest', () => promise);
  const start = ui.onShow();
  await new Promise(r => setImmediate(r));
  assert.equal(ui.data.templateLoading, true);
  ui.onHide();
  resolve({ rows: [{ id: 'stale' }] });
  await start;
  assert.deepEqual(ui.data.templates, []);
  assert.equal(ui.data.templateAllowed, false);
});

test('revoked template access clears earlier template information and download links', async t => {
  const { ui, snapshot } = page(t);
  snapshot.permissions = ['excel:template:download'];
  t.mock.method(api, 'flowRequest', async action => {
    if (action === 'excel.listTemplates') return { rows: [{ id: 't', mode: 'batch_create' }] };
    throw Object.assign(new Error('revoked'), { status: 403 });
  });
  await ui.onShow();
  ui.setData({ templateLink: 'https://signed.example/old', selectedSampleIds: ['s'] });
  await ui.generateTemplate();
  assert.deepEqual(ui.data.templates, []);
  assert.deepEqual(ui.data.templateSamples, []);
  assert.deepEqual(ui.data.selectedSampleIds, []);
  assert.equal(ui.data.templateLink, '');
  assert.match(ui.data.templateError, /暂无权限/);
});

test('样品详情直接打开单样品 XLSX，账号切换或页面离开后不再写入', async t => {
  const { result, files, calls, opened } = page(t);
  const config = require('../apps/miniprogram/config/cloudbase');
  const workspace = config.workspaceId;
  config.workspaceId = 'export-test';
  t.after(() => { config.workspaceId = workspace; });
  let actor = 'operator';
  t.mock.method(api, 'currentUser', () => ({ id: actor }));
  t.mock.method(api, 'hasPerm', key => key === 'sample:export:xlsx');
  global.wx.chooseMessageFile = () => assert.fail('导出不应选择聊天文件');
  result.total = 1;
  const { exportSample } = require('../apps/miniprogram/services/sample-workbook');
  const download = async () => exportSample('s1', 'operator', () => true);
  api.exportSamplesXlsx.mock.mockImplementation(async query => {
    assert.deepEqual([query.scope, query.sampleId], ['single', 's1']);
    return { bytes: 3, count: 1, revision: 4, base64: 'eGxz', fileName: '样品台账_20261123104218.xlsx' };
  });
  await download();
  assert.equal(calls[0].sampleId, 's1');
  assert.match(opened(), /\.xlsx$/);
  assert.equal(files.size, 1);
  files.clear();
  api.exportSamplesXlsx.mock.mockImplementation(async () => { actor = 'other'; });
  await download();
  assert.equal(files.size, 0);
  actor = 'operator';
  let visible = true;
  api.previewSampleExport.mock.mockImplementation(async () => { visible = false; return result; });
  await exportSample('s1', 'operator', () => visible);
  assert.equal(api.exportSamplesXlsx.mock.callCount(), 2);
  assert.equal(files.size, 0);
});
