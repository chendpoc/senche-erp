const test = require('node:test');
const assert = require('node:assert/strict');

test('sample gallery reads the current visible group and discards results from a hidden session', async () => {
  const api = require('../apps/miniprogram/services/warehouse-api');
  const savedRead = api.getSample;
  const savedPage = globalThis.Page;
  const savedWx = globalThis.wx;
  const modulePath = require.resolve('../apps/miniprogram/pages/sample-gallery/index.ts');
  let definition;
  let pending;
  let zoom;
  try {
    globalThis.Page = page => { definition = page; };
    globalThis.wx = { setNavigationBarTitle() {}, previewImage(options) { zoom = options; } };
    api.getSample = () => new Promise(resolve => { pending = resolve; });
    delete require.cache[modulePath];
    require(modulePath);
    const page = { ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch); } };
    page.onLoad({ id: 'sample-2', group: encodeURIComponent('样品实拍'), index: '2' });
    const sample = { images: ['a', 'b', 'c', 'd'], imageKinds: ['样品实拍', '包装', '样品实拍', '样品实拍'], imageUrls: ['signed-a', 'signed-b', 'signed-c', ''] };
    const first = page.onShow();
    pending({ sample });
    await first;
    assert.deepEqual(page.data.photos.map(row => row.index), [0, 2]);
    assert.equal(page.data.current, 1);
    page.zoom();
    assert.deepEqual(zoom, { current: 'signed-c', urls: ['signed-a', 'signed-c'] });
    page.changePhoto({ currentTarget: { dataset: { index: 0 } } });
    assert.equal(page.data.current, 0);
    const late = page.onShow();
    page.onHide();
    pending({ sample });
    await late;
    assert.deepEqual(page.data.photos, []);
    const revoked = page.onShow();
    pending(null);
    await revoked;
    assert.deepEqual(page.data.photos, []);
    assert.ok(page.data.error);
  } finally {
    delete require.cache[modulePath];
    api.getSample = savedRead;
    globalThis.Page = savedPage;
    globalThis.wx = savedWx;
  }
});
