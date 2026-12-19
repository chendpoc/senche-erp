const test = require('node:test');
const assert = require('node:assert/strict');

test('an administrator builds a category hierarchy and a buyer can pick an intermediate node without maintenance access', async () => {
  const store = new Map();
  global.wx = {
    getStorageSync(key) { return structuredClone(store.get(key)); },
    setStorageSync(key, value) { store.set(key, structuredClone(value)); },
    setNavigationBarTitle() {}, showToast() {}, navigateBack() {},
  };
  const api = require('../services/mock-api');
  const client = require.resolve('../apps/miniprogram/services/warehouse-api');
  require.cache[client] = { id: client, filename: client, loaded: true, exports: api };
  let model;
  global.Page = definition => { model = definition; };
  require('../apps/miniprogram/pages/categories/index.ts');
  const page = () => ({ ...model, data: structuredClone(model.data), setData(patch) { Object.assign(this.data, patch); } });
  const manage = page();
  manage.onLoad({});
  await manage.onShow();
  assert.equal(manage.data.allowed, false);
  await api.switchUser('admin');
  await manage.refresh();
  const root = manage.data.children[0];
  const event = (id) => ({ currentTarget: { dataset: { id } } });
  assert.ok(!manage.data.tree.some(node => node.parentId));
  manage.toggleNode(event(root.id));
  assert.ok(manage.data.tree.some(node => node.parentId === root.id));
  manage.actions(event(root.id));
  manage.askRemove();
  assert.equal(manage.data.removing, null);
  assert.equal(manage.data.menu.id, root.id);
  manage.closeMenu();
  manage.enter(root.id);
  manage.openEdit('add', root);
  manage.inputName({ detail: { value: '自定义' } });
  manage.inputCode({ detail: { value: 'custom' } });
  assert.equal(manage.data.editCode, 'CUSTOM');
  await manage.save();
  const child = manage.data.children.find(row => row.name === '自定义');
  manage.enter(child.id);
  manage.openEdit('add', child);
  manage.inputName({ detail: { value: '第三级' } });
  manage.inputCode({ detail: { value: 'LEVEL3' } });
  await manage.save();
  assert.deepEqual(manage.data.children[0].path, [root.name, '自定义', '第三级']);
  const leaf = manage.data.children[0];
  manage.actions(event(leaf.id));
  manage.askRemove();
  assert.equal(manage.data.removing.id, leaf.id);
  manage.cancelRemove();
  assert.ok(manage.data.children.some(node => node.id === leaf.id));
  manage.actions(event(leaf.id));
  manage.askRemove();
  await manage.remove();
  assert.equal(manage.data.children.length, 0);
  await api.switchUser('buyer-lin');
  const pick = page();
  let picked;
  pick.getOpenerEventChannel = () => ({ emit(event, node) { assert.equal(event, 'categoryPicked'); picked = node; } });
  pick.onLoad({ mode: 'pick', id: child.id });
  await pick.onShow();
  assert.equal(pick.data.allowed, true);
  assert.equal(pick.data.current.id, child.id);
  pick.startAdd();
  assert.equal(pick.data.edit, '');
  pick.pick();
  assert.deepEqual(picked.path, [root.name, '自定义']);
});
