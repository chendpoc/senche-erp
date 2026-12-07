const test = require('node:test');
const assert = require('node:assert/strict');

test('shelf search filters visible stock by name and code, preserving the full count and stable QR', async () => {
  const store = new Map();
  global.wx = {
    getStorageSync(key) { return structuredClone(store.get(key)); },
    setStorageSync(key, state) { store.set(key, structuredClone(state)); },
    setNavigationBarTitle() {},
  };
  const api = require('../services/mock-api');
  const client = require.resolve('../apps/miniprogram/services/warehouse-api');
  require.cache[client] = { id: client, filename: client, loaded: true, exports: api };
  let model;
  global.Page = definition => { model = definition; };
  require('../apps/miniprogram/pages/shelves/index.ts');
  for (const id of ['buyer-lin', 'admin']) {
    await api.switchUser(id);
    const page = { ...model, data: structuredClone(model.data), setData(patch) { Object.assign(this.data, patch); } };
    page.onLoad({ id: 'shelf-a' });
    await page.onShow();
    const names = page.data.rows.map(row => row.name);
    assert.ok(names.length);
    assert.deepEqual(page.data.filtered, page.data.rows);
    const row = page.data.rows[0];
    page.searchShelf({ detail: { value: row.code.toLowerCase() } });
    assert.deepEqual(page.data.filtered.map(item => item.id), [row.id]);
    page.searchShelf({ detail: { value: '不存在的测试名称' } });
    assert.equal(page.data.filtered.length, 0);
    assert.deepEqual(page.data.rows.map(item => item.name), names);
    page.showCode({ currentTarget: { dataset: { id: 'shelf-a' } } });
    assert.equal(page.data.payload, 'senche://shelf/shelf-a');
    page.hideCode();
    page.searchShelf({ detail: { value: ' ' + row.name + ' ' } });
    assert.ok(page.data.filtered.some(item => item.id === row.id));
    if (id !== 'admin') assert.equal(page.data.shelves.length, 0);
  }
});
