const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');

const confirm = { currentTarget: { dataset: { index: 1 } }, detail: {} };
const cancel = { currentTarget: { dataset: { index: 0 } }, detail: {} };
const tapRow = (index) => ({ currentTarget: { dataset: { index } } });
const fieldEvent = (index, field, value) => ({
  currentTarget: { dataset: { index, field } }, detail: { value },
});

async function receiptPage(role = 'admin', samples, options = {}) {
  const warehouse = require.resolve('../apps/miniprogram/services/warehouse-api');
  const originalWarehouse = require.cache[warehouse];
  const originalPage = globalThis.Page;
  const originalWx = globalThis.wx;
  const received = [];
  const inspections = [];
  const pagePath = require.resolve('../apps/miniprogram/pages/sample-receive/index');
  let page;
  globalThis.wx = { showToast() {} };
  globalThis.Page = (definition) => {
    page = {
      ...definition,
      data: structuredClone(definition.data),
      setData(patch) {
        for (const [key, value] of Object.entries(patch)) {
          const path = key.replace(/\[(\d+)\]/g, '.$1').split('.');
          const last = path.pop();
          path.reduce((obj, field) => obj[field], this.data)[last] = value;
        }
      },
    };
  };
  require.cache[warehouse] = { exports: {
    draftOwner: () => "test",
    uploadFlowFile: async (file, id) => "cloud://" + id + "/" + file.name,
    async getSnapshot() {
      return {
        user: { role, name: '测试员', canReceive: role === 'admin' || role === 'receiver', canApprove: role === 'admin', canConfirm: role === 'admin' || role === 'delegated' },
        samples: samples || [
          { id: 'sample-alpha', name: '测试瓶', code: 'TEST-01', reviewStatus: 'pending', status: 'transit', remainingQuantity: 3 },
          { id: 'sample-beta', name: '测试盒', code: 'TEST-02', reviewStatus: 'pending', status: 'transit', remainingQuantity: 4 },
        ],
        shelves: [{ id: 'a', name: 'A-01' }, { id: 'b', name: 'B-02' }],
      };
    },
    async registerReceipts(rows, commandId) {
      received.push({ stage: 'registered', rows, commandId });
      return rows.map((row, index) => ({ ...row, receiptBatchId: 'receipt-' + index, version: 1 }));
    },
    async inboundPreview() { return []; },
    async inspectReceipt(id, version, outcome, reason, form) {
      inspections.push({ id, version, outcome, reason, form });
      assert.ok(id);
      assert.ok(['passed', 'failed', 'closed'].includes(outcome));
      return { version: version + 1 };
    },
    async confirmReceipts(rows, commandId) {
      received.push({ stage: 'confirmed', rows, commandId });
      return rows.map(row => ({ remainingQuantity: row.expectedQuantity - row.quantity }));
    },
  } };
  try {
    require(pagePath);
    page.onLoad(options);
    await page.onShow();
    return { page, received, inspections, restore, changeRole(next) { role = next; } };
  } catch (error) {
    restore();
    throw error;
  }

  function restore() {
    delete require.cache[pagePath];
    if (originalWarehouse) require.cache[warehouse] = originalWarehouse;
    else delete require.cache[warehouse];
    globalThis.Page = originalPage;
    globalThis.wx = originalWx;
  }
}

function pickShelf(page, index, value) {
  page.pickShelf(fieldEvent(index, 'shelf', page.data.shelves.findIndex(s => s.id === value) + 1));
}

test('receipt popup binds visibility, editors, dismissal and confirmation', () => {
  const source = readFileSync(require.resolve('../apps/miniprogram/pages/sample-receive/index.wxml'), 'utf8');
  const [list, sheet] = source.split('<t-popup');
  assert.ok(sheet, 'the receipt popup is missing');
  const popup = sheet.slice(0, sheet.indexOf('>'));
  assert.match(popup, /\bvisible="{{dialogVisible}}"/);
  assert.match(popup, /\bplacement="bottom"/);
  assert.match(popup, /\bbind:visible-change="receiptVisibilityChange"/);
  assert.doesNotMatch(popup, /\bbind:(?:action|close)=/);

  const config = require('../apps/miniprogram/pages/sample-receive/index.json');
  assert.equal(config.usingComponents['t-popup'], 'tdesign-miniprogram/popup/popup');
  const component = readFileSync(require.resolve('../apps/miniprogram/miniprogram_npm/tdesign-miniprogram/popup/popup.js'), 'utf8');
  assert.match(component, /triggerEvent\("visible-change",\s*\{\s*visible:\s*(?:false|!1),\s*trigger:\s*"overlay"/);

  assert.match(list, /bind:tap="openReceiptSheet"/);
  assert.doesNotMatch(list.slice(list.indexOf('class="panel parcel-search"')), /t-stepper|t-textarea|openShelf/);
  assert.match(list, /group: 'receiptBatches'/);
  assert.match(sheet, /group: 'entries'/);
  assert.match(sheet, /<view\b[^>]*\bwx:if="{{dialogVisible}}"[^>]*\bclass="receipt-sheet\b/);
  assert.match(sheet, /<view\b[^>]*\bid="receipt-close"[^>]*\bbind:tap="dialogClose"/);
  assert.match(sheet, /<t-stepper[\s\S]*bind:change="stepQuantity"/);
  assert.match(sheet, /<input[\s\S]*bindinput="input"/);
  assert.match(sheet, /bindchange="pickShelf"/);
  assert.match(sheet, /<t-textarea[\s\S]*bind:change="input"/);
  const footer = sheet.match(/<\/scroll-view>\s*<view class="receipt-footer">([\s\S]*)/)?.[1];
  assert.ok(footer, 'receipt actions belong after the scrolling content');
  assert.match(footer, /<t-button\b[^>]*\bid="receipt-cancel"[^>]*\bdata-index="\{\{0\}\}"[^>]*\bbind:tap="dialogAction"/);
  assert.match(footer, /<t-button\b[^>]*\bid="receipt-confirm"[^>]*\bdata-index="\{\{1\}\}"[^>]*\bbind:tap="dialogAction"/);
});

test('opening starts blank and all dismissal paths retain row drafts without writes', async (t) => {
  const { page, received, restore } = await receiptPage();
  t.after(restore);
  assert.equal(page.data.dialogVisible, false);
  page.toggleAll();
  page.openReceiptSheet();
  assert.equal(page.data.dialogVisible, true);
  assert.equal(page.data.phase, 'edit');
  assert.equal(page.data.pending, null);
  assert.ok(page.data.entries.every((entry) => entry.quantity === '' && entry.shelfId === ''));
  page.stepQuantity(fieldEvent(0, 'quantity', 1));
  page.fillExpected(tapRow(1));
  pickShelf(page, 0, 'a');
  pickShelf(page, 1, 'b');
  page.input(fieldEvent(0, 'note', '少两件'));

  for (const dismiss of [
    () => page.dialogAction(cancel),
    () => page.dialogClose(),
    () => page.receiptVisibilityChange({ detail: { visible: false } }),
  ]) {
    dismiss();
    assert.equal(page.data.dialogVisible, false);
    assert.equal(page.data.phase, 'edit');
    assert.equal(received.length, 0);
    page.openReceiptSheet();
    assert.equal(page.data.dialogVisible, true);
    assert.equal(page.data.entries[0].quantity, 1);
    assert.equal(page.data.entries[0].shelfId, 'a');
    assert.equal(page.data.entries[0].note, '少两件');
    assert.equal(page.data.entries[1].quantity, '4');
    assert.equal(page.data.entries[1].shelfId, 'b');
  }
});

test('confirm validates in the sheet and sends the latest per-row values once', async (t) => {
  const { page, received, restore } = await receiptPage();
  t.after(restore);
  page.toggleAll();
  page.openReceiptSheet();
  assert.match(page.data.receiptBlocker, /请填写/);
  page.dialogAction(confirm);
  assert.match(page.data.error, /请填写/);
  page.fillExpected(tapRow(0));
  for (const invalid of ['2.5', '5', '0']) {
    page.input(fieldEvent(1, 'quantity', invalid));
    assert.match(page.data.receiptBlocker, /1 至 4 的整数/);
    page.dialogAction(confirm);
    assert.match(page.data.error, /1 至 4 的整数/);
  }
  page.input(fieldEvent(1, 'quantity', '2'));
  assert.match(page.data.receiptBlocker, /填写差异说明/);
  page.dialogAction(confirm);
  assert.match(page.data.error, /填写差异说明/);
  pickShelf(page, 0, 'a');
  pickShelf(page, 1, 'b');
  page.dialogAction(confirm);
  assert.match(page.data.error, /填写差异说明/);
  assert.equal(page.data.dialogVisible, true);
  assert.equal(received.length, 0);
  page.input(fieldEvent(1, 'note', '  少两件  '));
  await Promise.all([page.dialogAction(confirm), page.dialogAction(confirm)]);
  assert.equal(page.data.dialogVisible, false);
  assert.equal(received.length, 1);
  assert.equal(received[0].stage, 'registered');
  assert.equal(page.data.phase, 'registered');
  assert.match(received[0].commandId, /^receive-/);
  assert.deepEqual(received[0].rows, [
    { id: 'sample-alpha', quantity: 3, expectedQuantity: 3, shelfId: 'a', note: '' },
    { id: 'sample-beta', quantity: 2, expectedQuantity: 4, shelfId: 'b', note: '少两件' },
  ]);
  await page.inspect({ currentTarget: { dataset: { index: 0, outcome: 'passed' } } });
  await page.confirmInbound(tapRow(0));
  assert.equal(received.length, 2);
  assert.equal(received[1].rows.length, 1);
  assert.equal(received[1].rows[0].version, 2);
  assert.equal(received[1].stage, 'confirmed');
  assert.equal(page.data.phase, 'registered');
  await page.confirmInbound(tapRow(0));
  assert.equal(received.length, 2);
  await page.inspect({ currentTarget: { dataset: { index: 1, outcome: 'passed' } } });
  await page.confirmInbound(tapRow(1));
  assert.equal(page.data.phase, 'done');
  assert.equal(page.data.partial, true);
});

test('a buyer cannot open or submit the receipt sheet', async (t) => {
  const { page, received, restore } = await receiptPage('buyer');
  t.after(restore);
  page.openReceiptSheet();
  await page.dialogAction(confirm);
  assert.equal(page.data.allowed, false);
  assert.equal(page.data.dialogVisible, false);
  assert.equal(received.length, 0);
});


test('losing the administrator role discards the open receipt and its draft before another member can use it', async t => {
  const { page, received, restore, changeRole } = await receiptPage();
  t.after(restore);
  page.toggleAll();
  page.openReceiptSheet();
  page.input(fieldEvent(0, 'note', '旧收货备注'));
  page.onHide();
  changeRole('buyer');
  await page.onShow();
  assert.equal(page.data.allowed, false);
  assert.deepEqual(page.data.entries, []);
  assert.equal(page.data.dialogVisible, false);
  assert.equal(page.data.pending, null);
  await page.dialogAction(confirm);
  assert.deepEqual(received, []);
  changeRole('admin');
  await page.onShow();
  assert.equal(page.data.entries[0].note, '');
  assert.equal(page.data.selectedCount, 0);
});


test('new and partially received samples stay eligible while fully received samples leave the queue', async (t) => {
  const { page, restore } = await receiptPage('admin', [
    { id: 'new', name: '新样品', code: 'N-01', status: 'pending', remainingQuantity: 5 },
    { id: 'partial', name: '短收样品', code: 'P-01', status: 'stored', remainingQuantity: 2 },
    { id: 'complete', name: '收齐样品', code: 'C-01', status: 'stored', remainingQuantity: 0 },
    { id: 'v21-new', name: '新流程样品', code: 'V-01', status: 'N2_WAREHOUSE_IN', selectionStage: 'N2_WAREHOUSE_IN', remainingQuantity: 2 },
    { id: 'v21-reviewed', name: '已推进样品', code: 'V-02', status: 'N4_CONFIRM_MEETING', selectionStage: 'N4_CONFIRM_MEETING', remainingQuantity: 2 },
  ]);
  t.after(restore);
  assert.deepEqual(page.data.entries.map(row => row.id), ['new', 'partial', 'v21-new']);
});

test('receipt registration precedes shelf assignment and missing forms block confirmation', async (t) => {
  const { page, received, restore } = await receiptPage();
  t.after(restore);
  page.toggleAll();
  page.openReceiptSheet();
  page.fillExpected(tapRow(0));
  page.fillExpected(tapRow(1));
  await page.dialogAction(confirm);
  assert.equal(page.data.phase, 'registered');
  const client = require('../apps/miniprogram/services/warehouse-api');
  client.inboundPreview = async () => ['产品图片'];
  await page.confirmInbound(tapRow(0));
  assert.match(page.data.error, /产品图片/);
  assert.equal(received.length, 1);
  await page.inspect({ currentTarget: { dataset: { index: 0, outcome: 'failed' } } });
  assert.match(page.data.error, /原因/);
  assert.equal(page.data.receiptBatches[0].batchLabel, '待入库');
  page.data.receiptBatches[0].reason = '破损';
  await page.inspect({ currentTarget: { dataset: { index: 0, outcome: 'failed' } } });
  assert.equal(page.data.receiptBatches[0].batchLabel, '待入库');
  await page.confirmInbound(tapRow(0));
  assert.equal(received.length, 1);
  await page.inspect({ currentTarget: { dataset: { index: 0, outcome: 'passed' } } });
  assert.equal(page.data.receiptBatches[0].batchLabel, '待入库');
  assert.equal(page.data.receiptBatches[0].inboundReady, false);
  assert.match(page.data.receiptBatches[0].inboundIssue, /产品图片/);
  await page.confirmInbound(tapRow(0));
  assert.match(page.data.error, /产品图片/);
  assert.equal(received.length, 1);
  client.inboundPreview = async () => [];
  await page.retryInboundReadiness();
  assert.equal(page.data.receiptBatches[0].inboundReady, true);
  await page.confirmInbound(tapRow(0));
  assert.equal(received.length, 2);
  assert.equal(page.data.receiptBatches[0].batchLabel, '已入库');
});

test('reopen a pending batch without registering the same delivery twice', async (t) => {
  const { page, received, restore } = await receiptPage('delegated', [
    { reviewStatus: 'approved', id: 's', name: 'A', status: 'pending', remainingQuantity: 0, pendingInboundQuantity: 3 },
  ]);
  t.after(restore);
  const client = require('../apps/miniprogram/services/warehouse-api');
  client.getSample = async () => ({
    sample: page.data.waiting[0],
    receipts: [
      { state: 'confirmed', id: 'old', version: 2, quantity: 1 },
      { inspections: [{ outcome: 'passed' }], state: 'late', id: 'next', version: 4, quantity: 3 },
    ],
  });
  await page.resumeBatch({ currentTarget: { dataset: { id: 's' } } });
  assert.equal(page.data.choices.length, 1);
  page.chooseBatch(tapRow(0));
  assert.equal(page.data.receiptBatches[0].version, 4);
  page.data.receiptBatches[0].shelfId = 'b';
  await page.confirmInbound(tapRow(0));
  assert.equal(received.length, 1);
  assert.equal(received[0].stage, 'confirmed');
});

test('sample detail can register another receipt after the original quantity was fully received', async (t) => {
  const { page, received, restore } = await receiptPage('admin', [
    { id: 'complete', name: '收齐样品', reviewStatus: 'approved', status: 'stored', remainingQuantity: 0 },
  ], { id: 'complete' });
  t.after(restore);
  page.openReceiptSheet();
  page.input(fieldEvent(0, 'quantity', '1'));
  await page.dialogAction(confirm);
  assert.equal(received.length, 1);
  assert.equal(received[0].stage, 'registered');
  assert.equal(received[0].rows[0].quantity, 1);
});

test('registration and retry retain the server decision that a batch arrived after short closure', async t => {
  const api = require('../apps/miniprogram/services/warehouse-api.js');
  const server = require('../apps/miniprogram/services/server-api.ts');
  const batch = { id: 'batch', state: 'late', quantity: 1, version: 1 };
  t.mock.method(server, 'call', async path => {
    if (path === 'inbound/receipts') return batch;
    if (path.endsWith('%3Aconfirm')) return { status: 'absent' };
    return { status: 'found', result: batch };
  });
  const rows = [{ id: 'sample', quantity: 1 }];
  assert.equal((await api.registerReceipts(rows, 'test'))[0].state, 'late');
  const retry = await api.receiptResult('test', rows);
  assert.equal(retry.phase, 'registered');
  assert.equal(retry.result[0].state, 'late');
});

test('收样、质检分别提交冻结模板、数值和附件，复检不复用前次结论', async t => {
  const { page, received, inspections, restore } = await receiptPage('admin', [{
    id: 's', name: '茶样', reviewStatus: 'pending', status: 'transit', remainingQuantity: 1,
    intake: {
      receiptForm: { id: 'receive', fields: [{ field_key: 'weight', label: '净重', type: 'decimal', validation: { required: true } }] },
      inspectionForm: { id: 'inspect', fields: [{ field_key: 'color', label: '色泽', type: 'select', validation: { required: true, options: ['深', '浅'] } }] },
    },
  }], { id: 's' });
  t.after(restore);
  page.openReceiptSheet();
  page.fillExpected(tapRow(0));
  await page.dialogAction(confirm);
  assert.match(page.data.error, /净重/);
  const input = (group, value) => page.batchField({ currentTarget: { dataset: { group, index: 0, field: 0 } }, detail: { value } });
  const add = (group, name) => {
    globalThis.wx.chooseMessageFile = ({ success }) => success({ tempFiles: [{ name, path: "/tmp/" + name }] });
    return page.addFile({ currentTarget: { dataset: { group, index: 0 } } });
  };
  input('entries', '1.5');
  await add('entries', '清单.xlsx');
  await add('entries', '收样.png');
  let preview;
  globalThis.wx.previewImage = (input) => { preview = input; };
  const imageEvent = { currentTarget: { dataset: { group: 'entries', index: 0, file: 1 } } };
  page.previewEvidence(imageEvent);
  assert.deepEqual(preview, { current: '/tmp/收样.png', urls: ['/tmp/收样.png'] });
  await page.dialogAction(confirm);
  assert.equal(received[0].rows[0].formVersionId, 'receive');
  assert.deepEqual(received[0].rows[0].formValues, { weight: 1.5 });
  assert.deepEqual(received[0].rows[0].evidenceFiles, ['cloud://s/清单.xlsx', 'cloud://s/收样.png']);
  const inspect = outcome => page.inspect({ currentTarget: { dataset: { index: 0, outcome } } });
  await inspect('passed');
  assert.match(page.data.error, /色泽/);
  input('receiptBatches', '1');
  await add('receiptBatches', '记录.exe');
  assert.match(page.data.error, /请选择/);
  await add('receiptBatches', '报告.pdf');
  page.inspectionReason({ ...tapRow(0), detail: { value: '颜色偏浅' } });
  await inspect('failed');
  assert.deepEqual(inspections[0].form, { formVersionId: 'inspect', formValues: { color: '浅' }, evidenceFiles: ['cloud://s/报告.pdf'] });
  assert.equal(inspections[0].reason, '颜色偏浅');
  assert.deepEqual(page.data.receiptBatches[0].draft.files, []);
  input('receiptBatches', '0');
  await inspect('passed');
  assert.deepEqual(inspections[1].form, { formVersionId: 'inspect', formValues: { color: '深' } });
  assert.equal(inspections[1].version, 2);
});


test('confirming one batch preserves another batch readiness refreshed while confirmation is in flight', async (t) => {
  const {page, restore} = await receiptPage();
  t.after(restore);
  page.toggleAll();
  page.openReceiptSheet();
  page.fillExpected(tapRow(0));
  page.fillExpected(tapRow(1));
  await page.dialogAction(confirm);
  await page.inspect({currentTarget:{dataset:{index:0,outcome:'passed'}}});
  const client = require('../apps/miniprogram/services/warehouse-api');
  client.inboundPreview = async (id) => id === 'sample-beta' ? ['产品图片'] : [];
  await page.inspect({currentTarget:{dataset:{index:1,outcome:'passed'}}});
  assert.equal(page.data.receiptBatches[1].inboundReady, false);
  const started = Promise.withResolvers();
  const confirmed = Promise.withResolvers();
  client.confirmReceipts = async () => { started.resolve(); return confirmed.promise; };
  const confirmation = page.confirmInbound(tapRow(0));
  await started.promise;
  client.inboundPreview = async () => [];
  await page.retryInboundReadiness();
  assert.equal(page.data.receiptBatches[1].inboundReady, true);
  confirmed.resolve([{remainingQuantity:0}]);
  await confirmation;
  assert.equal(page.data.receiptBatches[0].finished, true);
  assert.equal(page.data.receiptBatches[1].inboundReady, true);
  assert.equal(page.data.receiptBatches[1].inboundIssue, '');
});

const flower = { id: 'flower', name: '荷花', categoryId: 'plants', category: ['花卉'], typeCode: 'FL',
  status: 'transit', independent: true, remainingQuantity: 1 };

test('独立样品从详情直接填写，一次确认只登记并入库一次，无需质检和货位', async t => {
  const {page, received, inspections, restore} = await receiptPage('admin', [flower], {id: flower.id});
  t.after(restore);
  assert.equal(page.data.dialogVisible, true);
  page.fillExpected(tapRow(0));
  await Promise.all([page.dialogAction(confirm), page.dialogAction(confirm)]);
  assert.deepEqual(received.map(item => item.stage), ['registered', 'confirmed']);
  assert.equal(received[1].commandId, received[0].commandId);
  assert.equal(received[1].rows[0].receiptBatchId, 'receipt-0');
  assert.equal(page.data.phase, 'done');
  assert.equal(inspections.length, 0);
});

test('分类无编码前缀时可直接登记和入库', async t => {
  const {page, received, restore} = await receiptPage('admin', [{...flower,typeCode:''}], {id:flower.id});
  t.after(restore);
  page.fillExpected(tapRow(0));
  await page.dialogAction(confirm);
  assert.deepEqual(received.map(item => item.stage), ['registered', 'confirmed']);
});

test('批量入库第二件超时，重试只确认原批次', async t => {
  const {page, received, restore} = await receiptPage('admin', [flower,{...flower,id:'other'}]);
  t.after(restore);
  const api = require('../apps/miniprogram/services/warehouse-api');
  const confirmRows = api.confirmReceipts;
  let times = 0;
  api.confirmReceipts = async (rows, key) => {
    const reply = await confirmRows(rows,key);
    if (++times === 2) throw new Error('网络中断');
    return reply;
  };
  page.toggleAll();
  page.openReceiptSheet();
  page.fillExpected(tapRow(0));
  page.fillExpected(tapRow(1));
  pickShelf(page, 1, 'b');
  await page.dialogAction(confirm);
  assert.equal(page.data.phase, 'stocking');
  assert.match(page.data.error, /网络中断/);
  await page.retryStock();
  assert.deepEqual(received.map(item => item.stage), ['registered','confirmed','registered','confirmed','confirmed']);
  assert.deepEqual(received[3],received[4]);
  assert.equal(received[4].rows[0].shelfId,'b');
  assert.equal(page.data.phase, 'done');
  assert.equal(page.data.receivedCount,2);
});

test('仅收样权限不能自动确认入库', async t => {
  const {page, received, restore} = await receiptPage('receiver', [flower], {id:flower.id});
  t.after(restore);
  page.fillExpected(tapRow(0));
  await page.dialogAction(confirm);
  assert.equal(page.data.phase, 'registered');
  assert.deepEqual(received.map(item => item.stage), ['registered']);
});

test('独立样品已登记未入库，无分类前缀也能仅确认原批次', async t => {
  const sample = {...flower, typeCode:'', remainingQuantity:0, pendingInboundQuantity:1};
  const {page, received, restore} = await receiptPage('admin', [sample], {id:flower.id});
  t.after(restore);
  const api = require('../apps/miniprogram/services/warehouse-api');
  api.getSample = async () => ({ sample, receipts:[{id:'existing',state:'pending',quantity:1,version:2}] });
  assert.equal(page.data.entries.length, 0);
  await page.resumeBatch({currentTarget:{dataset:{id:flower.id}}});
  await page.refreshInboundReadiness(true);
  await page.confirmInbound(tapRow(0));
  assert.equal(page.data.phase,'done');
  assert.deepEqual(received.map(item => item.stage),['confirmed']);
  assert.equal(received[0].rows[0].receiptBatchId,'existing');
});

test('合并签收返回部分成功时，只重试已登记的批次', async t => {
  const { page, received, restore } = await receiptPage('admin', [flower], { id: flower.id });
  t.after(restore);
  const api = require('../apps/miniprogram/services/warehouse-api');
  const register = api.registerReceipts;
  api.registerReceipts = async (rows, key, stock) => {
    assert.equal(stock, true);
    const [batch] = await register(rows, key);
    return [{ ...batch, confirmError: '确认入库超时' }];
  };
  page.fillExpected(tapRow(0));
  await page.dialogAction(confirm);
  assert.equal(page.data.phase, 'stocking');
  assert.match(page.data.error, /确认入库超时/);
  assert.equal(received.length, 1);
  await page.retryStock();
  assert.equal(page.data.phase, 'done');
  assert.deepEqual(received.map(item => item.stage), ['registered', 'confirmed']);
  assert.equal(received[1].rows[0].receiptBatchId, 'receipt-0');
  assert.equal(received[0].commandId, received[1].commandId);
});
