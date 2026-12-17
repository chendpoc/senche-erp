const test = require('node:test');
const assert = require('node:assert/strict');
const server = require('../apps/miniprogram/services/server-api.ts');
const api = require('../apps/miniprogram/services/warehouse-api.js');

test('meeting shows only selected samples and real photos, rechecks detail and role', async t => {
  const row = { id: 'a', reviewStatus: 'approved', preparationStatus: 'ready', categoryId: 'cat',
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
  assert.equal(cards[0].category,'水杯');
  assert.deepEqual(cards[0].photos,['photo']);
  assert.ok(!JSON.stringify(await api.meetingSamples('a')).includes('private'));
  Object.assign(row, { selectionStage: 'END', selectionMeetingReady: false });
  row.preparationStatus = 'reselect';
  await assert.rejects(api.meetingSamples('a'), /范围/);
  roles = ['warehouse_operator'];
  await assert.rejects(api.meetingSamples(), /权限/);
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
});
