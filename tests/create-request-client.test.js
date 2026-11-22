const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler');
const config = require('../config/cloudbase');

const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const fields = { name: '种子样品', category: ['家居生活', '杯壶器皿'], supplier: '厂家', quantity: 5, carrier: '顺丰速运', trackingNo: 'SEED-1', images: [] };

// 页面级 harness：wx 存储与云调用都是真实的，云函数是本机内存文档上的真实 handler
function harness() {
  let doc = { revision: 0, bootstrapOpenId: admin };
  let online = true;
  let failWrites = false;
  let appId = APP_ID;
  let openId = admin;
  const store = new Map();
  const modals = []; const sheets = []; const notifications = []; const navigations = [];
  const handler = createHandler({
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
  });
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId } }),
    getStorageSync: (key) => structuredClone(store.get(key)),
    setStorageSync: (key, value) => { if (failWrites) throw new Error('disk full'); store.set(key, structuredClone(value)); },
    removeStorageSync: (key) => { if (failWrites) throw new Error('disk full'); store.delete(key); },
    showToast: (value) => notifications.push(value.title),
    showModal: (options) => options.success(modals.shift() || { confirm: false }),
    showActionSheet: (options) => {
      const index = sheets.shift();
      if (index === undefined) options.fail(); else options.success({ tapIndex: index });
    },
    setNavigationBarTitle() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
    redirectTo: (target) => navigations.push(target.url),
    cloud: {
      init() {},
      callFunction: async ({ data }) => {
        if (!online) throw new Error('network down');
        return { result: await handler(data, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' }) };
      },
    },
  };
  ['../services/cloudbase', '../services/warehouse-api'].forEach((name) => { delete require.cache[require.resolve(name)]; });
  const api = require('../services/warehouse-api');
  const call = async (who, action, ...args) => handler({ action, args }, { OPENID: who, APPID: APP_ID, ENV: 'isolated-test-env' });
  async function run(who, action, ...args) {
    const result = await call(who, action, ...args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  }
  function page(name) {
    let definition; global.Page = (value) => { definition = value; };
    const file = require.resolve(`../pages/${name}/index`);
    delete require.cache[file];
    require(file);
    return Object.assign({}, definition, {
      data: structuredClone(definition.data),
      setData(values) {
        for (const [key, value] of Object.entries(values)) {
          const parts = key.replace(/\[(\d+)\]/g, '.$1').split('.');
          let target = this.data;
          for (const part of parts.slice(0, -1)) target = target[part];
          target[parts[parts.length - 1]] = value;
        }
      },
    });
  }
  const payload = () => JSON.parse(doc.payload);
  return {
    api, page, run, call, store, modals, sheets, notifications, navigations,
    doc: () => doc, state: () => payload().state, requests: () => payload().createRequests,
    online: (value) => { online = value; },
    failWrites: (value) => { failWrites = value; },
    setOpenId: (value) => { openId = value; },
    setAppId: (value) => { appId = value; },
    pendingKey: () => [...store.keys()].find((key) => key.startsWith('senche.cloud.pending.')),
  };
}

async function setup() {
  const h = harness();
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  await h.run(admin, 'saveSample', fields, '', 'create-seed-00000001', { intent: 'createNew' });
  h.setOpenId(buyer);
  return h;
}

function fill(p, values) {
  p.setData({ form: { ...p.data.form, category: ['家居生活', '杯壶器皿'], supplier: '厂家', quantity: '2', carrier: '顺丰速运', ...values } });
}
function chooseNewArchive(p) { p.typeChange({ detail: { value: p.data.types.length - 1 } }); }

test('the pending slot is scoped by app, environment, workspace and verified account', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.rememberWorkspace(state);
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-slot-00000001', intent: 'createNew', review: '', fields });
  const key = h.pendingKey();
  assert.ok(key.includes(APP_ID), key);
  assert.ok(key.includes(config.envId), key);
  assert.ok(key.includes(state.workspace.id) && key.includes(state.workspace.memberId) && key.includes(state.workspace.accountId), key);
  assert.equal(h.api.readPendingCreate().requestId, 'create-slot-00000001');
  // 同一范围只能有一个未核实的建档请求：旧号未终结前不换号
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-slot-00000002', intent: 'createNew', review: '', fields }), /仍待核实/);
  // 另一小程序环境（AppID）读不到这个槽
  h.setAppId('wxotherxxxxxxxxxxxxx');
  assert.equal(h.api.readPendingCreate(), null);
});

test('a failed local slot write stops the submit before anything is sent', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '本地槽失败', trackingNo: 'SLOT-FAIL' });
  chooseNewArchive(p);
  const before = h.state().samples.length;
  h.failWrites(true);
  await p.submit();
  h.failWrites(false);
  assert.equal(h.state().samples.length, before);
  assert.match(p.data.error, /disk full/);
  assert.deepEqual(h.requests(), { [`${h.state().users.find((user) => user.name === '仓库管理员').id}:create-seed-00000001`]: h.requests()[Object.keys(h.requests())[0]] });
});

test('the review prompt reuses an existing archive instead of minting a duplicate', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '种子样品', trackingNo: 'REVIEW-REUSE' });
  chooseNewArchive(p);
  h.sheets.push(0);
  await p.submit();
  assert.equal(h.state().types.length, 1);
  assert.equal(h.state().samples.length, 2);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(), null);
});

test('confirming a different specification creates one new archive and keeps the old one', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '种子样品', trackingNo: 'REVIEW-NEW' });
  chooseNewArchive(p);
  h.sheets.push(1);
  await p.submit();
  assert.equal(h.state().types.length, 2);
  assert.equal(h.state().samples.length, 2);
  const legacy = h.state().types[0];
  const scan = await h.run(admin, 'resolveCode', legacy.code);
  assert.deepEqual(scan.samples.map((sample) => sample.name), ['种子样品']);
});

test('an unresolved original number is replayed with its frozen parameters', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.rememberWorkspace(state);
  const frozen = { ...fields, name: '重放样品', trackingNo: 'REPLAY-1' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-replay-000001', intent: 'createNew', review: '', fields: frozen });
  const p = h.page('sample-form');
  h.sheets.push(0);
  await p.onLoad({});
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.state().types.length, 2);
  assert.equal(h.state().samples[0].trackingNo, 'REPLAY-1');
  assert.equal(h.api.readPendingCreate(), null);
  assert.match(h.navigations.at(-1), /sample-detail/);
});

test('a lost success reply is found by the original number and never duplicated', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.rememberWorkspace(state);
  const sent = { ...fields, name: '已落账样品', trackingNo: 'LOST-REPLY' };
  // 客户端先落盘再发送，随后响应丢失：本机仍留着原号
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-lost-00000001', intent: 'createNew', review: '', fields: sent });
  await h.run(buyer, 'saveSample', sent, '', 'create-lost-00000001', { intent: 'createNew' });
  assert.equal(h.state().samples.length, 2);
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.api.readPendingCreate(), null);
  assert.match(h.navigations.at(-1), new RegExp(h.state().samples[0].id));
});

test('ending an unresolved request writes a terminal state and then allows a new number', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.rememberWorkspace(state);
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-seal-00000001', intent: 'createNew', review: '', fields });
  const p = h.page('sample-form');
  h.sheets.push(1);        // 结束原提交
  h.modals.push({ confirm: true });
  await p.onLoad({});
  assert.deepEqual(h.requests()[`${state.workspace.memberId}:create-seal-00000001`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.api.readPendingCreate(), null);
  assert.equal(h.state().samples.length, 1);
  // 结束后可以改稿用新编号提交
  fill(p, { name: '结束后的新样品', trackingNo: 'AFTER-SEAL' });
  chooseNewArchive(p);
  await p.submit();
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.state().samples[0].trackingNo, 'AFTER-SEAL');
});

test('offline startup only reports that an unresolved request exists and never sends', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.rememberWorkspace(state);
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-offline-000001', intent: 'createNew', review: '', fields });
  h.online(false);
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(p.data.offline, true);
  assert.equal(p.data.loading, false);
  // 身份未确认时只报告存在未核实提交，界面上不展示原号
  assert.equal(p.data.pending.hidden, true);
  // 身份未确认时不展示冻结内容，也不静默清槽
  assert.equal(p.data.form.name, '');
  assert.ok(h.api.readPendingCreate());
  await p.submit();
  assert.equal(h.state().samples.length, 1);
  assert.deepEqual(h.navigations, []);
});
