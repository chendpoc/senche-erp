const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('../apps/miniprogram/services/server-api.ts');
const api = require('../apps/miniprogram/services/warehouse-api.js');

test('meeting shows only selected samples and real photos, rechecks detail and role', async t => {
  const row = { id: 'a', qrCode: 'SENCHE:SQ1:0123456789abcdef0123456789abcdef', reviewStatus: 'approved', preparationStatus: 'ready', categoryId: 'cat',
    supplier: 'private', ownerName: 'private', material: { parameters: '350ml', notes: 'private',
      productImages: ['file1','file2'], photoKinds: ['标签','样品实拍'] }, photoUrls: { file1:'private', file2:'photo' } };
  let roles = ['warehouse_manager'];
  t.mock.method(server, 'startSession', async () => {});
  t.mock.method(server, 'roleIds', () => roles);
  t.mock.method(server, 'currentUser', () => ({ id: 'admin' }));
  t.mock.method(server, 'hasPerm', () => true);
  t.mock.method(server, 'call', async path => {
    if (path === 'master/categories/lookup') return { rows: [{ id:'cat', name:'水杯' }] };
    if (path === 'samples/a') return row;
    return { rows: ['ready','preparing','unselected','eliminated','reselect',undefined].map((preparationStatus,i) =>
      ({ ...row, id: String(i), preparationStatus })).concat([{ ...row, archivedAt: 'today' }, { ...row, id:'b', reviewStatus:'pending' }]) };
  });
  const cards = await api.meetingSamples();
  assert.deepEqual(cards.map(card => card.status), ['ready']);
  Object.assign(row, { selectionStage: 'N4_CONFIRM_MEETING', selectionMeetingReady: false });
  await assert.rejects(api.meetingSamples('a'), /范围/);
  Object.assign(row, { selectionStage: 'N5_PRODUCT_MEETING', selectionMeetingReady: true, preparationStatus: 'preparing' });
  assert.equal((await api.meetingSamples('a'))[0].status, 'ready');
  assert.equal((await api.meetingSamples('a'))[0].qrPayload, row.qrCode);
  assert.equal(cards[0].qrPayload, undefined);
  assert.equal(cards[0].category,'水杯');
  assert.deepEqual(cards[0].photos,['photo']);
  row.material.productImages.push('https://example.test/second-sample.jpg');
  row.material.photoKinds.push('样品实拍');
  assert.deepEqual((await api.meetingSamples('a'))[0].photos, ['photo', 'https://example.test/second-sample.jpg']);
  assert.ok(!JSON.stringify(await api.meetingSamples('a')).includes('private'));
  Object.assign(row, { selectionStage: 'END', selectionMeetingReady: false });
  row.preparationStatus = 'reselect';
  await assert.rejects(api.meetingSamples('a'), /范围/);
  roles = ['warehouse_operator'];
  await assert.rejects(api.meetingSamples(), /权限/);
});


test('meeting list follows the authorized V2.1 meeting stage instead of legacy preparation or review flags', async t => {
  t.mock.method(server, 'startSession', async () => {});
  t.mock.method(server, 'roleIds', () => ['warehouse_manager']);
  t.mock.method(server, 'currentUser', () => ({ id: 'admin' }));
  t.mock.method(server, 'hasPerm', () => true);
  const base = { selectionStage: 'N5_PRODUCT_MEETING', selectionMeetingReady: true, preparationStatus: 'preparing' };
  t.mock.method(server, 'call', async path => path === 'master/categories/lookup' ? { rows: [] } : { rows: [
    { ...base, id: 'meeting' },
    { ...base, id: 'without-permission', selectionMeetingReady: false },
    { ...base, id: 'candidate', selectionStage: 'N4_CONFIRM_MEETING', preparationStatus: 'ready' },
    { ...base, id: 'finished', selectionStage: 'END' },
    { ...base, id: 'archived', archivedAt: 'today' },
  ] });
  assert.deepEqual((await api.meetingSamples()).map(card => card.id), ['meeting']);
});

test('meeting ignores results after leaving the page', async t => {
  let page, resolve;
  global.Page = value => { page = value; };
  require('../apps/miniprogram/pages/meeting/index.ts');
  delete global.Page;
  page.setData = patch => Object.assign(page.data, patch);
  t.mock.method(api, 'meetingSamples', () => new Promise(done => { resolve = done; }));
  page.onLoad({id:'a'});
  const pending = page.onShow();
  page.onHide();
  resolve([{id:'a'}]);
  await pending;
  assert.equal(page.data.sample, null);
  const oldPages = global.getCurrentPages;
  const oldWx = global.wx;
  const exits = [];
  global.getCurrentPages = () => [{ route: 'pages/samples/index' }, { route: 'pages/meeting/index' }, { route: 'pages/meeting/index' }];
  global.wx = { navigateBack: ({delta} = {}) => exits.push(delta ?? 1), reLaunch: ({url}) => exits.push(url), redirectTo: ({url}) => exits.push(url) };
  t.after(() => { global.getCurrentPages = oldPages; global.wx = oldWx; });
  page.returnToList();
  assert.deepEqual(exits, [1]);
  page.exit();
  assert.deepEqual(exits, [1, 2]);
  global.getCurrentPages = () => [{ route: 'pages/meeting/index' }];
  page.exit();
  assert.deepEqual(exits, [1, 2, '/pages/samples/index']);
  page.returnToList();
  assert.deepEqual(exits, [1, 2, '/pages/samples/index', '/pages/meeting/index']);
});
