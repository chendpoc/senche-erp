const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler');
const config = require('../config/cloudbase');

const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const fields = { name: '种子样品', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 5, carrier: '顺丰速运', trackingNo: 'SEED-1', images: [] };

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
    pendingKey: () => [...store.keys()].find((key) => key.startsWith('senche.cloud.pending.') && !key.endsWith('.index')),
    pendingKeys: () => [...store.keys()].filter((key) => key.startsWith('senche.cloud.pending.') && !key.endsWith('.index')),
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
  p.setData({ form: { ...p.data.form, category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: '2', carrier: '顺丰速运', ...values } });
}
function chooseNewArchive(p) { p.typeChange({ detail: { value: p.data.types.length - 1 } }); }

test('the pending slot is scoped by app, environment, workspace and verified account', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-slot-00000001', intent: 'createNew', review: '', fields });
  const key = h.pendingKey();
  assert.ok(key.includes(APP_ID), key);
  assert.ok(key.includes(config.envId), key);
  assert.ok(key.includes(state.workspace.id) && key.includes(state.workspace.memberId) && key.includes(state.workspace.accountId), key);
  assert.equal(h.api.readPendingCreate(state.workspace).requestId, 'create-slot-00000001');
  assert.equal(h.api.readPendingMarker().exists, true);
  // 同一范围只能有一个未核实的建档请求：旧号未终结前不换号
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-slot-00000002', intent: 'createNew', review: '', fields }), /仍待核实/);
  // 另一小程序环境（AppID）读不到这个槽
  h.setAppId('wxotherxxxxxxxxxxxxx');
  assert.equal(h.api.readPendingCreate(state.workspace), null);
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
  const state = await h.api.getSnapshot();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '种子样品', trackingNo: 'REVIEW-REUSE' });
  chooseNewArchive(p);
  h.sheets.push(0);
  await p.submit();
  assert.equal(h.state().types.length, 1);
  assert.equal(h.state().samples.length, 2);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(state.workspace), null);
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
  const frozen = { ...fields, name: '重放样品', trackingNo: 'REPLAY-1' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-replay-000001', intent: 'createNew', review: '', fields: frozen });
  const p = h.page('sample-form');
  h.sheets.push(0);
  await p.onLoad({});
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.state().types.length, 2);
  assert.equal(h.state().samples[0].trackingNo, 'REPLAY-1');
  assert.equal(h.api.readPendingCreate(state.workspace), null);
  assert.match(h.navigations.at(-1), /sample-detail/);
});

test('a lost success reply is found by the original number and never duplicated', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const sent = { ...fields, name: '已落账样品', trackingNo: 'LOST-REPLY' };
  // 客户端先落盘再发送，随后响应丢失：本机仍留着原号
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-lost-00000001', intent: 'createNew', review: '', fields: sent });
  await h.run(buyer, 'saveSample', sent, '', 'create-lost-00000001', { intent: 'createNew' });
  assert.equal(h.state().samples.length, 2);
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.api.readPendingCreate(state.workspace), null);
  assert.match(h.navigations.at(-1), new RegExp(h.state().samples[0].id));
});

test('ending an unresolved request writes a terminal state and then allows a new number', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-seal-00000001', intent: 'createNew', review: '', fields });
  const p = h.page('sample-form');
  h.sheets.push(1);        // 结束原提交
  h.modals.push({ confirm: true });
  await p.onLoad({});
  assert.deepEqual(h.requests()[`${state.workspace.memberId}:create-seal-00000001`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.api.readPendingCreate(state.workspace), null);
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
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-offline-000001', intent: 'createNew', review: '', fields });
  h.online(false);
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(p.data.offline, true);
  assert.equal(p.data.loading, false);
  // 身份未确认时只报告存在未核实提交，界面上不展示原号
  assert.equal(p.data.pending, null);
  assert.match(p.data.pendingHint, /存在待核实/);
  // 身份未确认时不展示冻结内容，也不静默清槽
  assert.equal(p.data.form.name, '');
  assert.ok(h.api.readPendingCreate(state.workspace));
  await p.submit();
  assert.equal(h.state().samples.length, 1);
  assert.deepEqual(h.navigations, []);
});

// —— 复评 01a20564 的 P1 项：账号隔离、冻结内容、坏终态、档案资格与规格 ——

test('switching account never shows, submits or clears another account frozen request', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const frozen = { ...fields, name: '买手待核实', trackingNo: 'ACCOUNT-SWITCH' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-account-000001', intent: 'createNew', review: '', fields: frozen });
  // 同一设备切到管理员：页面只报告存在其他范围的槽，不展示内容、不代其提交
  h.setOpenId(admin);
  const before = h.state().samples.length;
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(p.data.pending, null);
  assert.match(p.data.pendingHint, /其他账号或工作区/);
  assert.equal(p.data.form.name, '');
  fill(p, { name: '管理员样品', trackingNo: 'ADMIN-OWN' });
  chooseNewArchive(p);
  await p.submit();
  assert.equal(h.state().samples.length, before + 1);
  assert.equal(h.state().samples[0].trackingNo, 'ADMIN-OWN');
  // 买手槽原样保留；切回原账号后仍按原号恢复，不再多建一笔
  h.setOpenId(buyer);
  const back = h.api.readPendingCreate((await h.api.getSnapshot()).workspace);
  assert.equal(back.requestId, 'create-account-000001');
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'ACCOUNT-SWITCH').length, 0);
  const q = h.page('sample-form');
  h.sheets.push(0);
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'ACCOUNT-SWITCH').length, 1);
  assert.equal(h.api.readPendingCreate((await h.api.getSnapshot()).workspace), null);
});

test('a slot from another warehouse in the same environment is never opened', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  h.api.savePendingCreate({ workspace: { ...state.workspace, id: 'other-workspace' }, requestId: 'create-otherws-000001', intent: 'createNew', review: '', fields });
  assert.equal(h.api.readPendingCreate(state.workspace), null);
  assert.equal(h.api.readPendingMarker().exists, true);
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.equal(p.data.pending, null);
  assert.match(p.data.pendingHint, /其他账号或工作区/);
  await p.submit();
  assert.deepEqual(h.navigations, []);
});

test('a sent original number keeps its frozen content until the server confirms nothing was written', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const frozen = { ...fields, name: '冻结样品', trackingNo: 'FROZEN-1' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: frozen, phase: 'sent' });
  // 同号同内容的重放允许
  assert.equal(h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: frozen, phase: 'sent' }).requestId, 'create-frozen-000001');
  // 同号改内容或改意图：必须先核对原号，不能借候选核对覆盖冻结参数
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: { ...frozen, spec: '500 mL' }, phase: 'sent' }), /修改前请先核对原编号/);
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'useExisting', review: '', fields: frozen, phase: 'sent' }), /修改前请先核对原编号/);
  // 服务端确认这次调用零写入后才允许同一编号重新核对
  h.api.markPendingCreate(state.workspace, 'create-frozen-000001', 'reviewed');
  assert.equal(h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: { ...frozen, spec: '500 mL' }, phase: 'sent' }).fields.spec, '500 mL');
});

test('repeated candidate reviews keep the original number instead of rewriting it', async () => {
  const h = await setup();
  const numbers = [];
  const realSave = h.api.saveSample;
  h.api.saveSample = (fields, id, requestId, intent) => { if (!id) numbers.push(requestId); return realSave(fields, id, requestId, intent); };
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '种子样品', trackingNo: 'KEEP-NUMBER' });
  chooseNewArchive(p);
  // 两次候选核对都确认「这是不同规格」，编号必须始终是同一个
  h.sheets.push(1, 1);
  await p.submit();
  h.api.saveSample = realSave;
  assert.equal(numbers.length, 2);
  assert.equal(new Set(numbers).size, 1);
  assert.equal(Object.keys(h.requests()).length, 2);
  assert.equal(h.state().types.length, 2);
  assert.equal(h.state().samples.length, 2);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('ending an original number that already won opens the registered shipment', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const frozen = { ...fields, name: '竞争样品', trackingNo: 'RACE-WIN' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-sealwin-00001', intent: 'createNew', review: '', fields: frozen });
  await h.run(buyer, 'saveSample', frozen, '', 'create-sealwin-00001', { intent: 'createNew' });
  // 页面以为原号仍待核实；封存时服务端回 committed，必须立即打开原寄样
  const realResult = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async () => ({ status: 'pending' });
  const p = h.page('sample-form');
  h.sheets.push(1);
  h.modals.push({ confirm: true });
  await p.onLoad({});
  h.api.getCreateRequestResult = realResult;
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'RACE-WIN').length, 1);
  assert.match(h.navigations.at(-1), new RegExp(h.state().samples.find((sample) => sample.trackingNo === 'RACE-WIN').id));
  assert.ok(!h.notifications.includes('原提交仍未结束，请稍后核对'));
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a new archive without a recognizable specification is refused before anything is sent', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '无规格样品', trackingNo: 'NO-SPEC', spec: '   ' });
  chooseNewArchive(p);
  const before = h.state().samples.length;
  await p.submit();
  assert.match(p.data.error, /可辨认规格/);
  assert.equal(h.state().samples.length, before);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('an archived same-name archive is never reusable but keeps its history', async () => {
  const h = await setup();
  const seeded = (await h.api.getSnapshot()).types.find((type) => type.name === '种子样品');
  await h.run(admin, 'updateType', seeded.id, { archived: true });
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.ok(!p.data.types.some((type) => type.id === seeded.id));
  fill(p, { name: '种子样品', trackingNo: 'ARCHIVED-NEW', spec: '500 mL' });
  chooseNewArchive(p);
  h.sheets.push(0);
  await p.submit();
  assert.equal(h.state().types.length, 2);
  assert.equal(h.state().samples.length, 2);
  const scan = await h.run(admin, 'resolveCode', seeded.code);
  assert.equal(scan.kind, 'type');
  assert.equal(h.state().types.find((type) => type.id === seeded.id).archived, true);
});

test('a private colleague archive never appears in the form and cannot be selected', async () => {
  const h = await setup();
  const seeded = (await h.api.getSnapshot()).types.find((type) => type.name === '种子样品');
  await h.run(admin, 'updateType', seeded.id, { visibility: 'private' });
  const p = h.page('sample-form');
  await p.onLoad({});
  assert.ok(!p.data.types.some((type) => type.id === seeded.id));
  p.setData({ intent: 'useExisting', 'form.typeId': seeded.id });
  fill(p, { name: '私下选用', trackingNo: 'PRIVATE-PICK' });
  await p.submit();
  assert.match(p.data.error, /请选择有效的规格档案/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PRIVATE-PICK').length, 0);
});

test('a plain server rejection keeps the same number editable and never adds a second one', async () => {
  const h = await setup();
  const numbers = [];
  const realSave = h.api.saveSample;
  h.api.saveSample = (fields, id, requestId, intent) => { if (!id) numbers.push(requestId); return realSave(fields, id, requestId, intent); };
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '坏分类样品', trackingNo: 'BAD-CATEGORY', category: ['家居生活', '运输'] });
  chooseNewArchive(p);
  await p.submit();
  assert.match(p.data.error, /请选择有效分类/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'BAD-CATEGORY').length, 0);
  // 服务端已明确未写入：同一编号改内容重提，既不用结束原提交也不换号
  p.setData({ 'form.category': ['家居生活', '杯壶器皿'] });
  await p.submit();
  h.api.saveSample = realSave;
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'BAD-CATEGORY').length, 1);
  assert.equal(numbers.length, 2);
  assert.equal(new Set(numbers).size, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a lost response keeps the frozen content unusable for edits until the original number is checked', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '超时样品', trackingNo: 'TIMEOUT-1' });
  chooseNewArchive(p);
  const realSave = h.api.saveSample;
  h.api.saveSample = async () => { throw new Error('无法连接云仓库，请检查网络后重试'); };
  await p.submit();
  h.api.saveSample = realSave;
  assert.match(p.data.error, /无法连接云仓库/);
  const slot = p.data.pending;
  assert.equal(slot.phase, 'sent');
  const before = h.state().samples.length;
  // 结果未知时改内容再提交：页面先要求按原号核实，不会带着改稿发出（此处用户选了「稍后处理」）
  p.setData({ 'form.name': '超时样品改稿' });
  h.sheets.push(2);
  await p.submit();
  assert.equal(h.state().samples.length, before);
  // 本机槽同样拒绝改写冻结内容
  const workspace = (await h.api.getSnapshot()).workspace;
  assert.throws(() => h.api.savePendingCreate({ workspace, requestId: slot.requestId, intent: 'createNew', review: '', fields: { ...slot.fields, name: '超时样品改稿' }, phase: 'sent' }), /修改前请先核对原编号/);
  // 用户确认结束原提交后，才用新编号提交改稿
  h.sheets.push(1);
  h.modals.push({ confirm: true });
  await p.submit();
  assert.equal(h.api.readPendingMarker().exists, false);
  await p.submit();
  assert.equal(h.state().samples.filter((sample) => sample.name === '超时样品改稿').length, 1);
});
