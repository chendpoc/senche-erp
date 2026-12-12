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
    if(action==='excel.listTemplates')return {rows:[{id:'food',name:'食品 BOM',layout_type:'structured_form',mode:'batch_update'}],hasMore:false};
    return new Promise(resolve=>{finish=resolve;});
  });
  await ui.onShow();
  assert.equal(ui.data.templates[0].id,'food');
  assert.equal(ui.data.ledgerAllowed,false);
  await ui.previewRows();
  assert.equal(ui.data.preview,null);
  const pending=ui.generateTemplate();
  assert.deepEqual(calls.at(-1),['excel.exportTemplate',{templateId:'food',sampleIds:['sample-a']}]);
  ui.onHide();
  finish({url:'https://example.invalid/private-sheet.xlsx'});
  await pending;
  assert.equal(ui.data.templateLink,'');
  assert.equal(ui.data.allowed,false);
});

function importPage(t) {
  const fixture = page(t);
  const { snapshot, files, ui } = fixture;
  snapshot.user.sampleExport = false;
  snapshot.permissions = ['sample:import:xlsx'];
  delete snapshot.exportFilterOptions;
  t.mock.method(api, 'hasPerm', (code, state) => state.permissions.includes(code));
  t.mock.method(api, 'currentUser', () => ({ id: snapshot.workspace.memberId }));
  const file = { path: '/temp/edited.xlsx', name: 'edited.xlsx', size: 3 };
  files.set(file.path, Buffer.from('xls'));
  global.wx.chooseMessageFile = ({ success, extension }) => {
    assert.deepEqual(extension, ['xlsx']);
    success({ tempFiles: [file] });
  };
  global.wx.getFileSystemManager().readFile = ({ filePath, encoding, length, success }) => {
    assert.equal(length, 72 * 1024 + 1);
    success({ data: files.get(filePath).toString(encoding) });
  };
  return { ...fixture, file, ui };
}

test('import-only members select and preview once, then retry the same frozen commit after returning to the page', async (t) => {
  const { ui, opened } = importPage(t);
  const previewCalls = [];
  const commitCalls = [];
  const jobId = 'fixture-preview';
  const preview = { jobId, total: 2, passed: 1, failed: 1, rows: [], receiptUrl: 'https://storage.invalid/receipt' };
  global.wx.downloadFile = ({ url, success }) => {
    assert.equal(url, preview.receiptUrl);
    success({ statusCode: 200, tempFilePath: '/temp/receipt.xlsx' });
  };
  t.mock.method(api, 'call', async (path, options) => {
    if (path === 'excel/preview') {
      previewCalls.push(options);
      if (previewCalls.length === 1) throw Object.assign(new Error('未知结果'), { status: 503 });
      return preview;
    }
    assert.equal(path, 'excel/commit');
    commitCalls.push(options);
    if (commitCalls.length === 1) throw Object.assign(new Error('未知结果'), { status: 503 });
    return { jobId, status: 'committed', committed: 1, failed: 1 };
  });

  await ui.onShow();
  assert.equal(ui.data.importAllowed, true);
  assert.equal(ui.data.ledgerAllowed, false);
  ui.chooseImportFile();
  assert.equal(ui.data.importName, 'edited.xlsx');
  await Promise.all([ui.previewImport(), ui.previewImport()]);
  assert.equal(previewCalls.length, 1);
  await ui.previewImport();
  assert.equal(ui.data.importPreview.jobId, jobId);
  assert.deepEqual(previewCalls[0], previewCalls[1]);
  assert.equal(Object.values(ui.data).includes(previewCalls[0].body.contentBase64), false);
  await ui.openImportReceipt();
  assert.equal(opened(), '/temp/receipt.xlsx');

  await ui.commitImport();
  assert.equal(commitCalls.length, 0);
  ui.chooseImportMode({ currentTarget: { dataset: { mode: 'partial' } } });
  await Promise.all([ui.commitImport(), ui.commitImport()]);
  assert.equal(commitCalls.length, 1);
  assert.equal(ui.data.importCommitPending, true);
  ui.onHide();
  assert.equal(ui.data.importPreview, null);
  await ui.onShow();
  assert.equal(ui.data.importCommitPending, true);
  ui.chooseImportMode({ currentTarget: { dataset: { mode: 'atomic' } } });
  assert.equal(ui.data.importMode, 'partial');
  await ui.commitImport();
  assert.deepEqual(commitCalls[0], commitCalls[1]);
  assert.equal(ui.data.importResult.committed, 1);
  assert.equal(ui.data.importCommitPending, false);
  await ui.commitImport();
  assert.equal(commitCalls.length, 2);
});

test('invalid files and changes of account leave import data private', async (t) => {
  const { ui, file, snapshot } = importPage(t);
  const spy = t.mock.method(api, 'call', () => {
    throw new Error('unexpected server call');
  });
  await ui.onShow();
  file.size = 72 * 1024 + 1;
  ui.chooseImportFile();
  assert.equal(ui.data.importName, '');
  assert.match(ui.data.error, /72 KiB/);
  file.size = 3;
  ui.chooseImportFile();
  assert.equal(ui.data.importName, 'edited.xlsx');
  snapshot.workspace.memberId = 'other-member';
  await ui.previewImport();
  assert.equal(ui.data.importAllowed, false);
  assert.equal(ui.data.importName, '');
  assert.equal(spy.mock.callCount(), 0);
});

test('native picker can return across a page hide and clears its draft when import permission is lost', async (t) => {
  const { ui, file, snapshot } = importPage(t);
  let finish;
  global.wx.chooseMessageFile = ({ success }) => { finish = success; };
  await ui.onShow();
  ui.chooseImportFile();
  ui.onHide();
  finish({ tempFiles: [{ ...file, size: 72 * 1024 }] });
  assert.equal(ui.data.importName, '');
  await ui.onShow();
  assert.equal(ui.data.importName, 'edited.xlsx');
  ui.onHide();
  snapshot.permissions = [];
  await ui.onShow();
  assert.equal(ui.data.importAllowed, false);
  assert.equal(ui.data.importName, '');
});
