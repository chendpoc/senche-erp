const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../apps/miniprogram/services/warehouse-api');

function loadPage(t, path) {
  let definition;
  const scroll = [];
  global.wx = {
    showToast() {},
    enableAlertBeforeUnload() {},
    disableAlertBeforeUnload() {},
    getStorageInfoSync() {
      return { keys: [] };
    },
    getStorageSync() {},
    setNavigationBarTitle() {},
    showModal({ success }) {
      success({ confirm: true });
    },
    pageScrollTo({ selector }) {
      scroll.push(selector);
    },
  };
  global.Page = options => {
    definition = options;
  };
  const file = require.resolve('../apps/miniprogram/pages/' + path);
  delete require.cache[file];
  require(file);
  t.after(() => {
    delete global.wx;
    delete global.Page;
    delete require.cache[file];
  });
  return {
    ...definition,
    scroll,
    data: structuredClone(definition.data),
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if (key.startsWith('form.')) this.data.form[key.slice(5)] = value;
        else this.data[key] = value;
      }
    },
  };
}
const sample = 'sample-form/index.js';
const user = { id: 'm', role: 'internalBuyer', active: true };
const state = {
  user,
  progressiveIntake: true,
  workspace: { id: 'test', memberId: user.id },
  categoryNodes: [{ id: 'category', name: '食品', path: ['食品'] }],
};
const input = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value } });

test('progressive intake targets the first missing control, keeps private fields gated and preserves optional values', async t => {
  const page = loadPage(t, sample);
  t.mock.method(api, 'getFormContext', async () => state);
  t.mock.method(api, 'getDraft', async () => null);
  await page.onLoad({});
  assert.equal(page.data.error, '');
  assert.equal(page.data.loading, false);
  assert.equal(page.data.intent, 'createNew');
  assert.equal(page.data.showFiles, false);
  assert.equal(page.data.showSupply, false);
  assert.equal(page.data.photoSections.length, 4);
  await page.submit();
  page.input(input('name', '测试样品'));
  await page.submit();
  page.data.form.categoryId = 'category';
  await page.submit();
  page.input(input('description', '试用说明'));
  await page.submit();
  assert.deepEqual(page.scroll, ['#sample-name', '#sample-category', '#sample-description', '#sample-images']);
  page.data.form.images = ['photo'];
  page.input(input('cost', '123'));
  assert.ok(!page.data.form.cost);
  page.toggleSupply();
  page.input(input('spec', '100 克'));
  page.toggleSupply();
  assert.equal(page.data.showSupply, false);
  assert.equal(page.data.form.spec, '100 克');
  page.toggleFiles();
  page.data.form.documents = [{ name: '包装说明.pdf' }];
  page.toggleFiles();
  assert.equal(page.data.form.documents.length, 1);
  page.input(input('trackingNo', '123'));
  page.deliveryChange({ detail: { value: '0' } });
  assert.deepEqual(
    [page.data.form.deliveryMode, page.data.form.carrier, page.data.form.trackingNo],
    ['onsite', '', ''],
  );
  page.deliveryChange({ detail: { value: '1' } });
  assert.equal(page.data.form.deliveryMode, 'courier');
  assert.equal(page.validationIssue(), null);
  let saved;
  t.mock.method(api, 'saveDraft', async fields => {
    saved = structuredClone(fields);
  });
  await page.saveDraft();
  assert.equal(saved.spec, '100 克');
  assert.deepEqual(saved.documents, [{ name: '包装说明.pdf' }]);
  assert.equal(page.dirty, false);
});

test('restored intake opens supplied sections and existing samples keep edit and quantity restrictions', async t => {
  const page = loadPage(t, sample);
  t.mock.method(api, 'getFormContext', async () => state);
  t.mock.method(api, 'getDraft', async () => ({
    name: '草稿',
    supplier: '厂家',
    cost: '50',
    contact: '私密',
    documents: [{ name: '质检.pdf' }],
    categoryId: 'category',
    images: ['a.jpg', 'b.jpg'],
    imageKinds: ['样品实拍', '样品实拍'],
  }));
  await page.onLoad({});
  assert.equal(page.data.error, '');
  assert.equal(page.data.showSupply, true);
  assert.equal(page.data.showFiles, true);
  assert.ok(!Object.hasOwn(page.data.form, 'cost'));
  assert.ok(!Object.hasOwn(page.data.form, 'contact'));
  assert.equal(page.data.categoryLabel, '食品');
  assert.deepEqual(
    page.data.photoSections.find(s => s.name === '样品实拍').rows.map(r => r.index),
    [0, 1],
  );
  t.mock.method(api, 'getSample', async () => ({
    user,
    sample: {
      canEdit: true,
      name: '已入库',
      quantity: 2,
      deliveryMode: 'onsite',
      status: 'stored',
    },
  }));
  await page.onLoad({ id: 's' });
  assert.equal(page.data.locked, true);
  page.stepQuantity({ currentTarget: { dataset: { delta: 1 } } });
  page.deliveryChange({ detail: { value: 1 } });
  assert.equal(page.data.form.quantity, '2');
  assert.equal(page.data.form.deliveryMode, 'onsite');
  assert.equal(page.validationIssue(), null);
});

test('legacy intake still requires a manufacturer, explicit type and courier waybill', async t => {
  const page = loadPage(t, sample);
  t.mock.method(api, 'getFormContext', async () => ({ ...state, progressiveIntake: false }));
  t.mock.method(api, 'getDraft', async () => null);
  await page.onLoad({});
  assert.equal(page.data.error, '');
  Object.assign(page.data.form, { name: '旧版', category: ['食品'] });
  await page.submit();
  page.input(input('supplier', '厂家'));
  await page.submit();
  page.input(input('trackingNo', '123'));
  await page.submit();
  assert.deepEqual(page.scroll, ['#sample-supplier', '#sample-tracking', '#sample-type']);
});

test('tasks retry the failed page and ignore stale reads after a filter change', async t => {
  const page = loadPage(t, 'my-tasks/index.ts');
  let fail = true;
  const requests = [];
  const mock = t.mock.method(api, 'flowRequest', async (action, params) => {
    assert.equal(action, 'workflow.listTasks');
    requests.push(params.page);
    if (params.page === 2 && fail) throw new Error('网络中断');
    return { rows: [{ id: params.page, bucket: 'approve' }], hasMore: params.page === 1 };
  });
  await page.onShow();
  await page.more();
  assert.equal(page.data.error, '待办暂时无法加载，请重试');
  assert.equal(page.data.rows.length, 1);
  fail = false;
  await page.retry();
  assert.deepEqual(requests, [1, 2, 2]);
  assert.deepEqual(
    page.data.rows.map(r => r.id),
    [1, 2],
  );
  const { promise, resolve } = Promise.withResolvers();
  mock.mock.mockImplementation(async (_, args) =>
    args.bucket === 'approve' ? promise : { rows: [], hasMore: false },
  );
  const stale = page.select({ detail: { value: 3 } });
  await page.select({ detail: { value: 1 } });
  resolve({ rows: [{ id: 'outdated' }], hasMore: true });
  await stale;
  assert.deepEqual(page.data.rows, []);
  assert.equal(page.data.hasMore, false);
});

test('task loading distinguishes revoked sessions and permissions without exposing cloud errors', async t => {
  const page = loadPage(t, 'my-tasks/index.ts');
  let detail = {};
  t.mock.method(api, 'flowRequest', async () => {
    throw Object.assign(new Error('CLOUD_FUNCTION_ERROR'), detail);
  });
  await page.onShow();
  assert.equal(page.data.error, '待办暂时无法加载，请重试');
  detail = { code: 'FORBIDDEN' };
  await page.retry();
  assert.equal(page.data.error, '暂无权限查看待办，请联系管理员');
  detail = { status: 401 };
  await page.retry();
  assert.equal(page.data.error, '登录已失效，请重新登录');
});

test('losing permission while paging clears prior tasks and cannot reopen them', async t => {
  const page = loadPage(t, 'my-tasks/index.ts');
  t.mock.method(api, 'flowRequest', async (_action, { page }) => {
    if (page === 1) return { rows: [{ sampleId: 's', nodeKey: 'n' }], hasMore: true };
    throw Object.assign(new Error('revoked'), { status: 403 });
  });
  await page.onShow();
  assert.equal(page.data.rows.length, 1);
  await page.more();
  assert.deepEqual(page.data.rows, []);
  assert.equal(page.data.hasMore, false);
  assert.equal(page.data.page, 1);
  page.open({ currentTarget: { dataset: { index: 0 } } });
});
