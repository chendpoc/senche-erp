const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../apps/miniprogram/services/warehouse-api');

const user = { id: 'member', accountId: 'account', name: '测试成员', role: 'internalBuyer', active: true };
const workspace = { id: 'workspace', memberId: user.id, accountId: 'account' };
const state = {
  user,
  progressiveIntake: true,
  workspace,
  createProtocol: 2,
  categoryNodes: [{ id: 'category', name: '食品', path: ['食品'], label: '食品' }],
  suppliers: [],
  types: [],
};

function loadPage(t) {
  let definition;
  global.wx = {
    showToast() {},
    enableAlertBeforeUnload() {},
    disableAlertBeforeUnload() {},
    getStorageInfoSync() { return { keys: [] }; },
    getStorageSync() {},
    setNavigationBarTitle() {},
    showModal({ success }) { success({ confirm: true }); },
    pageScrollTo() {},
    redirectTo() {},
  };
  global.Page = options => { definition = options; };
  const file = require.resolve('../apps/miniprogram/pages/sample-form/index.js');
  delete require.cache[file];
  require(file);
  t.after(() => {
    delete global.wx;
    delete global.Page;
    delete require.cache[file];
  });
  return {
    ...definition,
    data: structuredClone(definition.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key.startsWith('form.')) this.data.form[key.slice(5)] = value;
        else this.data[key] = value;
      }
    },
  };
}

function input(field, value) {
  return { currentTarget: { dataset: { field } }, detail: { value } };
}

async function loadCreate(t) {
  const page = loadPage(t);
  t.mock.method(api, 'getFormContext', async () => state);
  t.mock.method(api, 'submitContext', () => state);
  t.mock.method(api, 'getDraft', async () => null);
  t.mock.method(api, 'cacheBatchDraft', async () => {});
  await page.onLoad({ first: '1' });
  return page;
}

test('form errors retain every field and enforce the fifty character name limit', async t => {
  const page = await loadCreate(t);
  const save = t.mock.method(api, 'saveSample', async () => { throw new Error('must not save'); });
  page.data.form.quantity = '0';
  await page.submit();
  assert.equal(page.data.submitted, true);
  assert.match(page.data.errors.name, /50/);
  assert.match(page.data.errors.quantity, /正整数/);
  assert.equal(page.data.errors.category, '请选择样品分类');
  assert.ok(page.data.errors.description);
  assert.ok(page.data.errors.images);
  page.input(input('name', '品'.repeat(51)));
  await page.submit();
  assert.equal(page.data.errors.name, '样品名称不能超过 50 个字');
  page.input(input('name', '真实样品'));
  assert.equal(Object.hasOwn(page.data.errors, 'name'), false);
  assert.equal(page.data.form.quantity, '0');
  assert.equal(save.mock.callCount(), 0);
});

test('an empty pending preflight continues to the server-verified save without claiming duplicate clearance', async t => {
  const page = await loadCreate(t);
  Object.assign(page.data.form, {
    name: '真实样品',
    categoryId: 'category',
    description: '真实说明',
    images: ['cloud://storage/material/existing.png'],
  });
  t.mock.method(api, 'reviewCreate', async (_fields, requestId, options) => ({
    status: 'pending', candidates: [], scope: options.scope, createProtocol: 2, requestId,
  }));
  t.mock.method(api, 'savePendingCreate', entry => ({ ...entry, scope: entry.workspace, verifiable: true }));
  t.mock.method(api, 'clearPendingCreate', () => {});
  t.mock.method(api, 'clearDraft', async () => {});
  const save = t.mock.method(api, 'saveSample', async () => ({
    id: 'sample-new', status: 'committed', canOpen: true, scope: workspace, createProtocol: 2,
  }));
  await page.submit();
  assert.equal(save.mock.callCount(), 1);
  assert.equal(save.mock.calls[0].arguments[1], '');
  assert.ok(save.mock.calls[0].arguments[2]);
  assert.equal(page.data.id, 'sample-new');
  assert.doesNotMatch(page.data.error, /查重通过/);
});

test('a failed image retries alone with the same request id and preserves other uploaded images', async t => {
  const page = loadPage(t);
  t.mock.method(api, 'getFormContext', async () => state);
  t.mock.method(api, 'submitContext', () => state);
  t.mock.method(api, 'getSample', async () => ({
    user,
    sample: {
      canEdit: true, name: '编辑样品', code: 'REAL-1', categoryId: 'category', quantity: 2,
      deliveryMode: 'courier', status: 'pending', description: '保留说明', version: 3,
      images: ['wxfile://first.png', 'wxfile://second.png'],
      imageKinds: ['样品实拍', '样品实拍'], imageUrls: ['wxfile://first.png', 'wxfile://second.png'],
    },
  }));
  await page.onLoad({ id: 'sample-1' });
  const save = t.mock.method(api, 'saveSample', async () => { throw new Error('must not save'); });
  let firstFailed = false;
  const upload = t.mock.method(api, 'uploadImages', async paths => {
    if (paths[0] === 'wxfile://first.png' && !firstFailed) {
      firstFailed = true;
      throw new Error('网络中断');
    }
    return [paths[0] === 'wxfile://first.png' ? 'cloud://storage/material/first.png' : 'cloud://storage/material/second.png'];
  });
  await page.submit();
  const requestId = page.data.requestId;
  assert.equal(page.data.imageUploads[0].state, 'error');
  assert.equal(page.data.imageUploads[1].state, 'ready');
  assert.equal(page.data.form.name, '编辑样品');
  assert.equal(page.data.form.description, '保留说明');
  assert.equal(save.mock.callCount(), 0);
  await page.retryImageUpload({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(page.data.requestId, requestId);
  assert.equal(page.data.form.images[0], 'cloud://storage/material/first.png');
  assert.equal(page.data.imageUploads[0].state, 'ready');
  assert.equal(upload.mock.calls.at(-1).arguments[3].requestId, requestId);
  assert.equal(save.mock.callCount(), 0);
});

test('a failed document retries alone without clearing its name or other form values', async t => {
  const page = await loadCreate(t);
  Object.assign(page.data.form, {
    name: '真实样品', categoryId: 'category', description: '真实说明',
    images: ['cloud://storage/material/existing.png'],
    documents: [{ name: '真实检测.pdf', path: 'wxfile://report.pdf', kind: '检测报告' }],
  });
  let failed = true;
  const upload = t.mock.method(api, 'uploadPhoto', async () => {
    if (failed) { failed = false; throw new Error('网络中断'); }
    return 'cloud://storage/material/report.pdf';
  });
  t.mock.method(api, 'reviewCreate', async (_fields, _requestId, options) => ({
    status: 'pending', candidates: [], scope: options.scope, createProtocol: 2,
  }));
  const save = t.mock.method(api, 'saveSample', async () => { throw new Error('must not save'); });
  await page.submit();
  const requestId = page.data.requestId;
  assert.match(page.data.form.documents[0].uploadError, /网络|重试/);
  assert.equal(page.data.form.documents[0].name, '真实检测.pdf');
  assert.equal(page.data.form.name, '真实样品');
  await page.retryDocumentUpload({ currentTarget: { dataset: { index: 0 } } });
  assert.equal(page.data.form.documents[0].fileId, 'cloud://storage/material/report.pdf');
  assert.equal(page.data.form.documents[0].uploadError, '');
  assert.equal(page.data.requestId, requestId);
  assert.equal(upload.mock.calls.at(-1).arguments[0].requestId, requestId);
  assert.equal(save.mock.callCount(), 0);
});

test('append without a usable type id is explicitly pending and never becomes a new sample form', async t => {
  const page = loadPage(t);
  const read = t.mock.method(api, 'getFormContext', async () => { throw new Error('must not read'); });
  await page.onLoad({ typeId: '' });
  assert.equal(page.data.unavailable, true);
  assert.equal(page.data.unavailableTitle, '追加批次入口待确认');
  assert.match(page.data.unavailableDescription, /typeId/);
  assert.equal(read.mock.callCount(), 0);

  const valid = loadPage(t);
  t.mock.method(api, 'getFormContext', async () => ({
    ...state,
    types: [{ id: 'type-1', name: '真实规格', code: 'REAL-TYPE', categoryId: 'category', selectable: true }],
  }));
  t.mock.method(api, 'getDraft', async () => null);
  await valid.onLoad({ typeId: 'type-1' });
  assert.equal(valid.data.draftTypeId, 'type-1');
  assert.match(valid.data.appendCodeHint, /REAL-TYPE/);
  assert.equal(valid.validationIssue(), null);
});


test('append saves through the existing create chain and opens only the returned real id', async t => {
  const page = loadPage(t);
  const typedState = {
    ...state,
    types: [{ id: 'type-1', name: '真实规格', code: 'REAL-TYPE', categoryId: 'category', selectable: true }],
  };
  t.mock.method(api, 'getFormContext', async () => typedState);
  t.mock.method(api, 'submitContext', () => typedState);
  t.mock.method(api, 'getDraft', async () => null);
  t.mock.method(api, 'cacheBatchDraft', async () => {});
  t.mock.method(api, 'savePendingCreate', entry => ({ ...entry, verifiable: true }));
  t.mock.method(api, 'clearPendingCreate', () => {});
  t.mock.method(api, 'clearDraft', async () => {});
  const save = t.mock.method(api, 'saveSample', async (fields, id, requestId) => ({
    id: 'real-batch-id', status: 'committed', canOpen: true, scope: workspace, createProtocol: 2, requestId,
  }));
  const routes = [];
  global.wx.redirectTo = ({ url }) => routes.push(url);
  await page.onLoad({ typeId: 'type-1' });
  page.input(input('quantity', '3'));
  await page.submit();
  assert.equal(save.mock.callCount(), 1);
  assert.equal(save.mock.calls[0].arguments[0].typeId, 'type-1');
  assert.equal(save.mock.calls[0].arguments[0].quantity, 3);
  assert.equal(save.mock.calls[0].arguments[1], '');
  assert.match(save.mock.calls[0].arguments[2], /^create-/);
  assert.equal(page.data.requestId, '');
  assert.deepEqual(routes, ['/pages/sample-detail/index?id=real-batch-id&saved=created']);
});
