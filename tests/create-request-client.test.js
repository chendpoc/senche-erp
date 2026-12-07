const { admitFixtureMembers, admittedFixtureDocument } = require('../scripts/demo/phone-fixture.cts');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler');
const config = require('../apps/miniprogram/config/cloudbase');
delete config.sourceSha;
Object.assign(config, { mode: 'production', functionName: 'sencheWarehouse' });
const accountOf = (openId) => require('node:crypto').createHash('sha256').update(openId).digest('hex');

const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const fields = { name: '种子样品', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 5, carrier: '顺丰速运', trackingNo: 'SEED-1', images: [] };
const imagePrefix = 'cloud://isolated-test-env.bucket/';
const photo = 'wxfile://private-photo.jpg';
const jpeg = Buffer.from([255, 216, 255]).toString('base64');

// 页面级 harness：wx 存储与云调用都是真实的，云函数是本机内存文档上的真实 handler
function harness(release, env) {
  let doc = admittedFixtureDocument(admin);
  let online = true;
  let failWrites = false;
  let appId = APP_ID;
  let openId = admin;
  const store = new Map();
  const photos = new Map();
  const prefix = release ? 'cloud://' + release.envId + '.bucket/' : imagePrefix;
  const envId = release?.envId || 'isolated-test-env';
  const modals = []; const sheets = []; const notifications = []; const navigations = []; const seenModals = [];
  const handler = createHandler({
    allowLegacyEnrollment: true,
    demoRelease: release,
    imageDirectory: release?.imageDirectory,
    target: release ? () => release : undefined,
    env: release ? { SENCHE_DEMO_DIRECT_UPLOAD: '1', SENCHE_WAREHOUSE_SIGNING_KEY: 'direct-upload-fixture' } : env,
    filePrefix: prefix,
    upload: async (path, bytes) => { photos.set(prefix + path, bytes); return prefix + path; },
    download: async (id) => photos.get(id),
    temporaryUrls: async (ids) => ids.map((id) => photos.has(id) ? 'https://example.test/photo' : ''),
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload: admitFixtureMembers(payload) };
      return true;
    },
  });
  global.wx = {
    getAccountInfoSync: () => ({ miniProgram: { appId, envVersion: release ? 'develop' : 'release' } }),
    getStorageSync: (key) => structuredClone(store.get(key)),
    setStorageSync: (key, value) => { if (failWrites) throw new Error('disk full'); store.set(key, structuredClone(value)); },
    removeStorageSync: (key) => { if (failWrites) throw new Error('disk full'); store.delete(key); },
    showToast: (value) => notifications.push(value.title),
    showModal: (options) => { seenModals.push({ title: options.title, content: options.content }); options.success(modals.shift() || { confirm: false }); },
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
        return { result: await handler(data, { OPENID: openId, APPID: appId, ENV: envId }) };
      },
    },
  };
  ['../apps/miniprogram/services/cloudbase', '../apps/miniprogram/services/warehouse-api'].forEach((name) => { delete require.cache[require.resolve(name)]; });
  const api = require('../apps/miniprogram/services/warehouse-api');
  const call = async (who, action, ...args) => {
    // 真实客户端在每个建档动作里都带本轮确认的范围：种子调用同样补上
    const scoped = [...args];
    const data = doc.payload ? JSON.parse(doc.payload) : null;
    const scope = { id: WORKSPACE_ID, memberId: data ? data.members[accountOf(who)] : 'admin', accountId: accountOf(who) };
    if (action === 'saveSample' && !scoped[1] && scoped[3] && typeof scoped[3] === 'object' && !scoped[3].scope) scoped[3] = { ...scoped[3], scope };
    if (action === 'reviewCreate' && scoped[2] && typeof scoped[2] === 'object' && !scoped[2].scope) scoped[2] = { ...scoped[2], scope };
    if ((action === 'getCreateRequestResult' || action === 'sealCreateRequest') && scoped.length < 2) scoped[1] = scope;
    return handler({ action, args: scoped, sourceSha: release?.sourceSha }, { OPENID: who, APPID: APP_ID, ENV: envId });
  };
  async function run(who, action, ...args) {
    const result = await call(who, action, ...args);
    assert.equal(result.ok, true, result.message);
    // 业务字段视图：回包里的范围与协议标识由 echo 用例单独验证
    if (!['saveSample', 'reviewCreate', 'getCreateRequestResult', 'sealCreateRequest'].includes(action)) return result.data;
    const rest = { ...result.data };
    delete rest.scope;
    delete rest.createProtocol;
    return rest;
  }
  function page(name) {
    let definition; global.Page = (value) => { definition = value; };
    const file = require.resolve(name === 'samples' ? '../apps/miniprogram/pages/samples/index.ts' : `../apps/miniprogram/pages/${name}/index`);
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
    api, page, run, call, store, photos, prefix, modals, sheets, notifications, navigations, seenModals,
    doc: () => doc, state: () => payload().state, requests: () => payload().createRequests,
    online: (value) => { online = value; },
    failWrites: (value) => { failWrites = value; },
    setOpenId: (value) => { openId = value; },
    setAppId: (value) => { appId = value; },
    pendingKey: () => [...store.keys()].find((key) => key.startsWith('senche.cloud.pending.') && !key.endsWith('.index')),
    pendingKeys: () => [...store.keys()].filter((key) => key.startsWith('senche.cloud.pending.') && !key.endsWith('.index')),
  };
}

async function setup(env) {
  const h = harness(undefined, env);
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'internalBuyer', openId: buyer });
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

test('a new shipment reuses the selected archive and its QR opens that shipment after scanning', async () => {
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
  assert.equal(h.api.readPendingCreate(state.workspace), null);
  const id = h.state().samples.find((sample) => sample.trackingNo === 'REVIEW-REUSE').id;
  const createdUrl = h.navigations.at(-1);
  assert.equal(createdUrl, `/pages/sample-detail/index?id=${id}&saved=created`);
  const detail = h.page('sample-detail');
  detail.onLoad(Object.fromEntries(new URLSearchParams(createdUrl.split('?')[1])));
  const committedRevision = h.doc().revision;
  await Promise.all([detail.onShow(), detail.refresh()]);
  assert.equal(detail.data.codeVisible, true);
  assert.match(detail.data.qrPayload, /^SENCHE:SQ1:[0-9a-f]{32}$/);
  assert.equal(h.doc().revision, committedRevision);
  detail.closeCode();
  await detail.onShow();
  assert.equal(detail.data.codeVisible, false);

  const query = h.page('sample-query');
  query.onLoad();
  await query.onShow();
  let scan;
  global.wx.scanCode = (options) => { scan = options; };
  global.wx.navigateTo = ({ url }) => h.navigations.push(url);
  query.scanCode();
  await scan.success({ result: detail.data.qrPayload });
  const scannedUrl = h.navigations.at(-1);
  assert.equal(scannedUrl, `/pages/sample-detail/index?id=${id}`);
  const scanned = h.page('sample-detail');
  scanned.onLoad(Object.fromEntries(new URLSearchParams(scannedUrl.split('?')[1])));
  await scanned.onShow();
  assert.equal(scanned.data.sample.trackingNo, 'REVIEW-REUSE');
  assert.equal(scanned.data.codeVisible, false);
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

test('a connection failure retains the form and first safe diagnostic, then retries with the original number', async (t) => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '网络失败后继续', trackingNo: 'CLOUD-FAILURE-RETRY' });
  chooseNewArchive(p);
  const form = structuredClone(p.data.form);
  const actual = global.wx.cloud.callFunction;
  const requestIds = [];
  const warnings = t.mock.method(console, 'warn', () => {});
  global.wx.cloud.callFunction = async (input) => {
    if (input.data.action === 'saveSample') {
      requestIds.push(input.data.args[2]);
      if (requestIds.length === 1) throw {
        errCode: -502002, errMsg: 'request timeout; raw-private-value https://example.invalid/?signature=keep-out',
        requestId: '12345678-1234-4567-8910-123456789abc',
      };
    }
    return actual(input);
  };
  await p.submit();
  assert.deepEqual(p.data.form, form);
  assert.equal(p.data.pending.requestId, requestIds[0]);
  assert.match(p.data.error, /保存结果未确认/);
  const failure = h.api.getFirstCloudFailure();
  assert.equal(failure.action, 'saveSample');
  assert.equal(failure.errCode, '-502002');
  assert.equal(failure.errMsg, 'timeout');
  assert.equal(failure.requestId, '12345678-1234-4567-8910-123456789abc');
  assert.doesNotMatch(JSON.stringify(warnings.mock.calls[0].arguments), /raw-private-value|signature|CLOUD-FAILURE-RETRY/);
  h.sheets.push(0);
  await p.submit();
  assert.deepEqual(requestIds, [requestIds[0], requestIds[0]]);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === form.trackingNo).length, 1);
  assert.deepEqual(h.api.getFirstCloudFailure(), failure);
  assert.equal(warnings.mock.calls.length, 1);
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

test('retrying initial connection rechecks the route and account before showing the form', async () => {
  const h = await setup();
  const sample = h.state().samples[0];
  h.online(false);
  const p = h.page('sample-form');
  await p.onLoad({ id: sample.id });
  assert.equal(p.data.offline, true);
  assert.equal(p.data.workspace, null);
  h.setOpenId(admin);
  h.online(true);
  await p.retryConnection();
  assert.equal(p.data.offline, false);
  assert.equal(p.data.loading, false);
  assert.equal(p.data.id, sample.id);
  assert.equal(p.data.form.name, sample.name);
  assert.equal(p.data.workspace.accountId, accountOf(admin));
  assert.equal(h.state().samples.length, 1);
});

test('a failed submit snapshot does not read the attachment or send any writes', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '提交前核对', trackingNo: 'PHOTO-SNAPSHOT', images: [photo] });
  chooseNewArchive(p);
  const original = structuredClone(p.data.form);
  const actual = global.wx.cloud.callFunction;
  const actions = [];
  global.wx.getFileSystemManager = () => assert.fail('read before scope confirmation');
  global.wx.cloud.callFunction = async (input) => {
    actions.push(input.data.action);
    if (input.data.action === 'getSnapshot') throw { errCode: -502002 };
    return actual(input);
  };
  await p.submit();
  assert.deepEqual(actions, ['getSnapshot']);
  assert.deepEqual(p.data.form, original);
  assert.equal(p.data.offline, false);
  assert.match(p.data.error, /提交前无法核对/);
  assert.equal(JSON.parse(p.data.failureDiagnostic).action, 'getSnapshot');
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('local read and cloud upload failures keep the photo and the same unsent request number', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '图片重试', trackingNo: 'PHOTO-RETRY', images: [photo] });
  chooseNewArchive(p);
  const original = structuredClone(p.data.form);
  const actual = global.wx.cloud.callFunction;
  const actions = [];
  global.wx.getFileSystemManager = () => ({
    stat({ success }) { success({ stats: { size: 3 } }); },
    readFile({ fail }) { fail({ errCode: 1300002, errMsg: 'private path wxfile://private-photo.jpg' }); },
  });
  global.wx.cloud.callFunction = async (input) => {
    actions.push(input.data.action);
    if (input.data.action === 'uploadImage') throw {
      errCode: -502002, errMsg: 'request timeout private path wxfile://private-photo.jpg',
      requestId: '12345678-1234-4567-8910-123456789abc',
    };
    return actual(input);
  };
  await p.submit();
  const requestId = p.data.requestId;
  assert.ok(requestId);
  assert.match(p.data.error, /无法读取本机图片/);
  assert.deepEqual(actions, ['getSnapshot']);
  assert.deepEqual(p.data.form, original);
  assert.equal(JSON.parse(p.data.failureDiagnostic).action, 'readImage');
  global.wx.getFileSystemManager = () => ({
    stat({ success }) { success({ stats: { size: 3 } }); },
    readFile({ success }) { success({ data: jpeg }); },
  });
  await p.submit();
  assert.match(p.data.error, /图片上传失败/);
  assert.deepEqual(actions, ['getSnapshot', 'getSnapshot', 'uploadImage']);
  assert.deepEqual(p.data.form, original);
  assert.equal(p.data.requestId, requestId);
  assert.equal(h.api.readPendingMarker().exists, false);
  let copied;
  global.wx.setClipboardData = ({ data }) => { copied = data; };
  p.copyFailureDiagnostic();
  const diagnostic = JSON.parse(copied);
  assert.equal(diagnostic.action, 'uploadImage');
  assert.equal(diagnostic.errCode, '-502002');
  assert.equal(diagnostic.requestId, '12345678-1234-4567-8910-123456789abc');
  assert.doesNotMatch(copied, /private-photo|PHOTO-RETRY|openid|create-/);
});

test('a small photo selected from the album is saved unchanged after the file is ready', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '相册选图', trackingNo: 'PHOTO-ALBUM' });
  chooseNewArchive(p);
  let finishSave;
  global.wx.chooseMedia = ({ success, sizeType, sourceType }) => {
    assert.deepEqual(sizeType, ['original']);
    assert.ok(sourceType.includes('album'));
    return success({ tempFiles: [{ tempFilePath: 'wxfile://album.jpg' }] });
  };
  global.wx.getFileSystemManager = () => ({
    saveFile({ success }) { finishSave = () => success({ savedFilePath: photo }); },
    stat({ success }) { success({ stats: { size: 3 } }); },
    readFile({ success }) { success({ data: jpeg }); },
  });
  const actual = global.wx.cloud.callFunction;
  const uploaded = [];
  global.wx.cloud.callFunction = async (input) => {
    if (input.data.action === 'uploadImage') uploaded.push(input.data.args[0]);
    return actual(input);
  };
  p.chooseImages({ currentTarget: { dataset: { kind: '标签' } } });
  await p.submit();
  assert.equal(h.state().samples.length, 1);
  finishSave();
  await settle();
  assert.deepEqual(p.data.form.images, [photo]);
  await p.submit();
  assert.deepEqual(uploaded, [jpeg]);
  const saved = h.state().samples.find((sample) => sample.trackingNo === 'PHOTO-ALBUM');
  assert.equal(saved.images.length, 1);
  assert.deepEqual(saved.imageKinds, ['标签']);
  const edit = h.page('sample-form');
  await edit.onLoad({ id: saved.id });
  const group = edit.data.photoSections.find((section) => section.name === '标签');
  assert.deepEqual(group.rows, [{ index: 0, src: 'https://example.test/photo' }]);
  edit.removeImage({ currentTarget: { dataset: { index: 0 } } });
  await edit.submit();
  const reopened = await h.api.getSample(saved.id);
  assert.deepEqual(reopened.sample.images, []);
  assert.deepEqual(reopened.sample.imageKinds, []);
});

test('a 5 MB photo is compressed to the actual byte limit and keeps its original request on retry', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '相册大图', trackingNo: 'PHOTO-COMPRESS', images: [photo] });
  chooseNewArchive(p);
  const original = structuredClone(p.data.form);
  let inputSize = 5_000_001;
  let failCompression = true;
  const max = 512 * 1024;
  // Both sizes occupy the same number of base64 characters.
  const output = Buffer.alloc(max + 1);
  output.set([255, 216, 255]);
  const exports = [];
  const canvas = {
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    createImage() {
      return { width: 4000, height: 3000, set src(path) { assert.equal(path, photo); this.onload(); } };
    },
  };
  global.wx.createSelectorQuery = () => ({
    select: () => ({ node: (receive) => ({ exec: () => receive({ node: canvas }) }) }),
  });
  global.wx.canvasToTempFilePath = ({ destWidth, destHeight, quality, fileType, success, fail }) => {
    if (failCompression) { fail({ errCode: 123 }); return; }
    exports.push([destWidth, destHeight, quality, fileType]);
    success({ tempFilePath: quality === 0.88 ? 'too-big' : 'fits' });
  };
  global.wx.getFileSystemManager = () => ({
    stat({ path, success }) { success({ stats: { size: path === photo ? inputSize : max } }); },
    readFile({ filePath, success }) {
      assert.notEqual(filePath, photo, 'large originals are not read as base64');
      success({ data: (filePath === 'fits' ? output.subarray(0, max) : output).toString('base64') });
    },
  });
  const actual = global.wx.cloud.callFunction;
  const uploaded = [];
  let savedRequest;
  global.wx.cloud.callFunction = async (input) => {
    if (input.data.action === 'uploadImage') {
      uploaded.push(Buffer.from(input.data.args[0], 'base64').length);
      assert.ok(Buffer.byteLength(JSON.stringify(input.data)) < 700_000);
      if (uploaded.length === 1) throw { errCode: -502002 };
    }
    if (input.data.action === 'saveSample') savedRequest = input.data.args[2];
    return actual(input);
  };
  await p.submit();
  assert.match(p.data.error, /超过 5 MB/);
  assert.deepEqual(exports, []);
  const requestId = p.data.requestId;
  inputSize = 5_000_000;
  await p.submit();
  assert.match(p.data.error, /照片处理未完成，请重新提交/);
  assert.deepEqual(p.data.form, original);
  assert.equal(p.data.requestId, requestId);
  assert.equal(JSON.parse(p.data.failureDiagnostic).action, 'prepareImage');
  assert.deepEqual(uploaded, []);
  failCompression = false;
  await p.submit();
  assert.match(p.data.error, /图片上传失败/);
  assert.deepEqual(p.data.form, original);
  assert.equal(p.data.requestId, requestId);
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.equal(h.state().samples.length, 1);
  await p.submit();
  assert.deepEqual(exports, [
    [2400, 1800, 0.88, 'jpg'], [2400, 1800, 0.76, 'jpg'],
    [2400, 1800, 0.88, 'jpg'], [2400, 1800, 0.76, 'jpg'],
  ]);
  assert.deepEqual(uploaded, [max, max]);
  assert.equal(savedRequest, requestId);
  const saved = h.state().samples.filter((sample) => sample.trackingNo === 'PHOTO-COMPRESS');
  assert.equal(saved.length, 1);
  assert.ok(saved[0].images[0].startsWith(imagePrefix));
  const reopened = await h.api.getSample(saved[0].id);
  assert.deepEqual(reopened.sample.images, saved[0].images);
});

test('demo streams the original near-5 MB photo to storage and retries against one sample', async (t) => {
  const release = { ...require('../config/demo-target.json'), sourceSha: 'a'.repeat(40) };
  const oldConfig = { ...config };
  Object.assign(config, release, { mode: 'demo' });
  t.after(() => {
    for (const key of Object.keys(release)) delete config[key];
    Object.assign(config, oldConfig);
  });
  const h = harness(release);
  await h.api.getSnapshot();
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  h.setOpenId(buyer);
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '直传标签图', trackingNo: 'PHOTO-DIRECT', images: [photo, photo], imageKinds: ['样品实拍', '标签'] });
  chooseNewArchive(p);
  const original = structuredClone(p.data.form);
  const bytes = Buffer.alloc(4_999_999, 12);
  bytes.set([255, 216, 255]);
  global.wx.getFileSystemManager = () => ({
    stat({ success }) { success({ stats: { size: bytes.length } }); },
    readFile({ filePath, encoding, length, success }) {
      assert.equal(filePath, photo);
      assert.equal(encoding, undefined);
      assert.equal(length, 8);
      success({ data: Uint8Array.from(bytes.subarray(0, 8)).buffer });
    },
  });
  let uploads = 0;
  global.wx.cloud.uploadFile = async ({ cloudPath, filePath, config: target }) => {
    assert.equal(target.env, release.envId);
    assert.equal(filePath, photo);
    assert.ok(cloudPath.startsWith(release.imageDirectory + 'incoming/' + accountOf(buyer) + '/'));
    if (++uploads === 1) throw { errCode: -502002 };
    const fileID = h.prefix + cloudPath;
    h.photos.set(fileID, bytes);
    return { fileID };
  };
  const actual = global.wx.cloud.callFunction;
  let saves = 0;
  let savedId;
  global.wx.cloud.callFunction = async (input) => {
    const { action, args } = input.data;
    assert.notEqual(action, 'uploadImage');
    assert.ok(Buffer.byteLength(JSON.stringify(args)) < 4096);
    const response = await actual(input);
    if (action === 'saveSample') {
      assert.equal(++saves, 1);
      assert.equal(args[2], p.data.requestId);
      assert.match(args[0].images[0], /\/direct\//);
      assert.equal(response.result.ok, true, response.result.message);
      savedId = response.result.data.id;
      throw { errCode: -502002 };
    }
    return response;
  };
  await p.submit();
  const requestId = p.data.requestId;
  assert.ok(requestId);
  assert.deepEqual(p.data.form, original);
  assert.equal(JSON.parse(p.data.failureDiagnostic).action, 'uploadFile');
  assert.equal(h.state().samples.length, 0);
  await p.submit();
  assert.equal(p.data.pending.requestId, requestId);
  assert.match(p.data.error, /保存结果未确认/);
  await p.submit();
  assert.equal(saves, 1);
  assert.equal(uploads, 2);
  assert.equal(h.state().samples.length, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
  h.setOpenId(admin);
  const reopened = await h.api.getSample(savedId);
  assert.equal(reopened.sample.images.length, 2);
  assert.equal(reopened.sample.images[0], reopened.sample.images[1]);
  assert.deepEqual(reopened.sample.imageKinds, ['样品实拍', '标签']);
  assert.deepEqual(reopened.sample.imageUrls, ['https://example.test/photo', 'https://example.test/photo']);
  assert.deepEqual(h.photos.get(reopened.sample.images[0]), bytes);
});

test('an ambiguous save result after photo upload is reconciled without reupload or duplicate creation', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '带图保存回包丢失', trackingNo: 'PHOTO-SAVE', images: [photo] });
  chooseNewArchive(p);
  const original = structuredClone(p.data.form);
  global.wx.getFileSystemManager = () => ({
    stat({ success }) { success({ stats: { size: 3 } }); },
    readFile({ success }) { success({ data: jpeg }); },
  });
  const actual = global.wx.cloud.callFunction;
  const writes = [];
  global.wx.cloud.callFunction = async (input) => {
    const { action, args } = input.data;
    if (action === 'uploadImage' || action === 'saveSample') writes.push(action);
    const result = await actual(input);
    if (action === 'saveSample') {
      assert.equal(result.result.ok, true, result.result.message);
      assert.equal(args[2], p.data.requestId);
      // The warehouse can report UNAVAILABLE when the result of a database call is ambiguous.
      return { result: { ok: false, code: 'UNAVAILABLE', message: '仓库暂时不可用' } };
    }
    return result;
  };
  await p.submit();
  assert.match(p.data.error, /保存结果未确认/);
  assert.equal(JSON.parse(p.data.failureDiagnostic).action, 'saveSample');
  assert.equal(JSON.parse(p.data.failureDiagnostic).errCode, 'UNAVAILABLE');
  assert.deepEqual(p.data.form, original);
  assert.equal(p.data.pending.requestId, p.data.requestId);
  const revision = h.doc().revision;
  await p.submit();
  assert.deepEqual(writes, ['uploadImage', 'saveSample']);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PHOTO-SAVE').length, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.match(h.navigations.at(-1), /sample-detail/);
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

test('a sent original number keeps its frozen content until the server seals it', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const frozen = { ...fields, name: '冻结样品', trackingNo: 'FROZEN-1' };
  // 写入槽就等于即将发出：原号与原参数从此不可改写
  const slot = h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: frozen });
  assert.equal(slot.requestId, 'create-frozen-000001');
  // 同号同内容的重放允许，并累计发送次数
  assert.equal(h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: frozen }).attempts, 2);
  // 同号改内容或改意图：即使服务端回了一次零写入，也要先按原号核实并在服务端结束原号
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'createNew', review: '', fields: { ...frozen, spec: '500 mL' } }), /修改前请先按原编号核对/);
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozen-000001', intent: 'useExisting', review: '', fields: frozen }), /修改前请先按原编号核对/);
});

test('repeated candidate reviews keep the original number instead of rewriting it', async () => {
  const h = await setup();
  const numbers = [];
  const realSave = h.api.saveSample;
  const realReview = h.api.reviewCreate;
  h.api.reviewCreate = (fields, requestId, intent) => { numbers.push(requestId); return realReview(fields, requestId, intent); };
  h.api.saveSample = (fields, id, requestId, intent) => { if (!id) numbers.push(requestId); return realSave(fields, id, requestId, intent); };
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '种子样品', trackingNo: 'KEEP-NUMBER' });
  chooseNewArchive(p);
  // 预核发现同名档案，确认「这是不同规格」后正式提交：两步都用同一个编号
  h.sheets.push(1);
  await p.submit();
  h.api.saveSample = realSave;
  h.api.reviewCreate = realReview;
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
  // 页面以为原号仍待核实（回包带本轮范围，与真实服务端一致）；封存时服务端回 committed
  const realResult = h.api.getCreateRequestResult;
  const workspace = (await h.api.getSnapshot()).workspace;
  h.api.getCreateRequestResult = async () => ({ status: 'pending', scope: workspace, createProtocol: 2 });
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
  // 预核阶段就用真实校验拦住坏字段：不写槽、不发正式提交
  assert.match(p.data.error, /请选择有效分类/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'BAD-CATEGORY').length, 0);
  assert.equal(numbers.length, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
  // 改好后再提交：同一个编号只发一次正式提交
  p.setData({ 'form.category': ['家居生活', '杯壶器皿'] });
  await p.submit();
  h.api.saveSample = realSave;
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'BAD-CATEGORY').length, 1);
  assert.equal(numbers.length, 1);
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
  assert.match(p.data.error, /保存结果未确认/);
  const slot = p.data.pending;
  assert.ok(slot && slot.requestId);
  const before = h.state().samples.length;
  // 结果未知时改内容再提交：页面先要求按原号核实，不会带着改稿发出（此处用户选了「稍后处理」）
  p.setData({ 'form.name': '超时样品改稿' });
  h.sheets.push(2);
  await p.submit();
  assert.equal(h.state().samples.length, before);
  // 本机槽同样拒绝改写冻结内容
  const workspace = (await h.api.getSnapshot()).workspace;
  assert.throws(() => h.api.savePendingCreate({ workspace, requestId: slot.requestId, intent: 'createNew', review: '', fields: { ...slot.fields, name: '超时样品改稿' }, phase: 'sent' }), /修改前请先按原编号核对/);
  // 用户确认结束原提交后，才用新编号提交改稿
  h.sheets.push(1);
  h.modals.push({ confirm: true });
  await p.submit();
  assert.equal(h.api.readPendingMarker().exists, false);
  await p.submit();
  assert.equal(h.state().samples.filter((sample) => sample.name === '超时样品改稿').length, 1);
});

// —— 复评 01a2058c-a749：逐动作范围与协议确认、停写闸门、冻结重放的候选行 ——

test('a page opened under another account refuses to send instead of using the previous scope', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '范围变化样品', trackingNo: 'SCOPE-CHANGED' });
  chooseNewArchive(p);
  // 页面打开后切到管理员：本轮确认的范围已失效
  h.setOpenId(admin);
  const before = h.state().samples.length;
  await p.submit();
  assert.equal(h.state().samples.length, before);
  assert.match(p.data.error, /已变化/);
  assert.deepEqual(h.navigations, []);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a cloud function rolled back to one without the create protocol stops the submit', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '回滚样品', trackingNo: 'ROLLBACK-1' });
  chooseNewArchive(p);
  // 回滚后的服务端按旧版快照回复：没有 workspace / createProtocol
  const real = h.api.getSnapshot;
  h.api.getSnapshot = async () => {
    const rest = { ...(await real()) };
    delete rest.workspace;
    delete rest.createProtocol;
    return rest;
  };
  await p.submit();
  h.api.getSnapshot = real;
  assert.match(p.data.error, /已变化/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'ROLLBACK-1').length, 0);
  assert.deepEqual(h.navigations, []);
});

test('a paused create gate stops the submit before any slot is written', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '停写样品', trackingNo: 'PAUSE-1' });
  chooseNewArchive(p);
  const real = h.api.getSnapshot;
  h.api.getSnapshot = async () => ({ ...(await real()), createPaused: true });
  await p.submit();
  h.api.getSnapshot = real;
  assert.match(p.data.error, /建档已暂停/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PAUSE-1').length, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a frozen original number whose candidate set changed can only be closed instead of minting a duplicate', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const frozen = { ...fields, name: '种子样品', trackingNo: 'FROZEN-ROWS' };
  h.api.savePendingCreate({ workspace: state.workspace, requestId: 'create-frozenrows-001', intent: 'createNew', review: '', fields: frozen });
  const p = h.page('sample-form');
  // 先选「原内容重新提交」；重放时同名档案仍在，冻结号不能再核定 → 只给「结束原提交」；最后确认结束
  h.sheets.push(0, 0);
  h.modals.push({ confirm: true }, { confirm: true });
  await p.onLoad({});
  // 候选行逐项给人看：名称、规格、编号与可用件，而不是只给一句「继续」
  assert.ok(h.seenModals.some((modal) => /种子样品 · 350 mL · YP-/.test(modal.content)), JSON.stringify(h.seenModals));
  // 没有借重放新建同名档案，原号以终态收敛
  assert.equal(h.state().types.filter((type) => type.name === '种子样品').length, 1);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'FROZEN-ROWS').length, 0);
  assert.deepEqual(h.requests()[`${state.workspace.memberId}:create-frozenrows-001`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.api.readPendingMarker().exists, false);
  // 结束后用新编号提交：这次先经候选核对，确认是不同规格才新建
  fill(p, { name: '种子样品', trackingNo: 'FROZEN-ROWS' });
  chooseNewArchive(p);
  h.sheets.push(1);
  await p.submit();
  assert.equal(h.state().types.filter((type) => type.name === '种子样品').length, 2);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'FROZEN-ROWS').length, 1);
});

// —— 复评 01a205a3-93c1：固定归属、每次发送前的协议守卫、实际发送前冻结、停写期间的收敛 ——

test('a page keeps its original ownership and requires re-entry once the scope changes', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '归属固定样品', trackingNo: 'OWNER-FIXED' });
  chooseNewArchive(p);
  const owned = { ...p.data.workspace };
  // 页面打开后切到管理员：本轮确认的归属失效，页面作废
  h.setOpenId(admin);
  await p.submit();
  assert.equal(p.data.stale, true);
  // 新范围不回写旧页面：页面上留的仍是打开时确认的那一轮
  assert.deepEqual(p.data.workspace, owned);
  assert.match(p.data.error, /已变化/);
  // 切回原账号也不复活：必须重新进入页面才能继续
  h.setOpenId(buyer);
  await p.submit();
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'OWNER-FIXED').length, 0);
  assert.deepEqual(h.navigations, []);
  assert.equal(h.api.readPendingMarker().exists, false);
  // 重新进入后再提交才生效
  const q = h.page('sample-form');
  await q.onLoad({});
  fill(q, { name: '归属固定样品', trackingNo: 'OWNER-FIXED' });
  chooseNewArchive(q);
  assert.equal(q.data.stale, false);
  await q.submit();
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'OWNER-FIXED').length, 1);
});

test('a create reply that cannot be matched to this page is never landed', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '缺协议样品', trackingNo: 'NO-PROTOCOL' });
  chooseNewArchive(p);
  const workspace = (await h.api.getSnapshot()).workspace;
  const realSave = h.api.saveSample;
  // 回包带同一归属但协议过低（例如热修后的中间版本）：不得当成可落地结果
  h.api.saveSample = async (...args) => ({ ...(await realSave(...args)), createProtocol: 1 });
  await p.submit();
  h.api.saveSample = realSave;
  assert.deepEqual(h.navigations, []);
  assert.ok(h.notifications.some((title) => /回包与当前范围不一致/.test(title)), JSON.stringify(h.notifications));
  assert.equal(p.data.stale, true);
  // 本机槽仍然保留冻结的原号：下一次进入页面只能按原编号收敛
  const slot = h.api.readPendingCreate(workspace);
  assert.ok(slot);
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'NO-PROTOCOL').length, 1);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('the pre-write review re-confirms the ownership right before it is sent', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '逐步确认样品', trackingNo: 'PER-STEP' });
  chooseNewArchive(p);
  const realSnapshot = h.api.getSnapshot;
  const realReview = h.api.reviewCreate;
  let confirmations = 0;
  let reviews = 0;
  h.api.getSnapshot = async () => {
    confirmations += 1;
    const state = await realSnapshot();
    // 提交开始后的第二次确认（预核发出前）看到另一个仓库
    return confirmations === 1 ? state : { ...state, workspace: { ...state.workspace, id: 'other-workspace' } };
  };
  h.api.reviewCreate = (...args) => { reviews += 1; return realReview(...args); };
  await p.submit();
  h.api.getSnapshot = realSnapshot;
  h.api.reviewCreate = realReview;
  assert.equal(confirmations, 2);
  assert.equal(reviews, 0);
  assert.equal(p.data.stale, true);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PER-STEP').length, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a candidate that appears after the pre-flight can only close the original number', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '迟到候选样品', trackingNo: 'LATE-CANDIDATE' });
  chooseNewArchive(p);
  const realSave = h.api.saveSample;
  const sent = [];
  h.api.saveSample = async (fields, id, requestId, intent) => {
    if (!id) {
      // 预核通过时还没有同名档案；正式保存前同事新建了一个
      await h.run(admin, 'saveSample', { ...fields, name: '迟到候选样品', spec: '500 mL', trackingNo: 'COLLEAGUE-1' }, '', 'create-colleague-00001', { intent: 'createNew' });
    }
    sent.push({ requestId, intent: intent && intent.intent });
    return realSave(fields, id, requestId, intent);
  };
  h.modals.push({ confirm: true }, { confirm: true });
  h.sheets.push(0);
  await p.submit();
  h.api.saveSample = realSave;
  // 正式提交只发出一次，且没有借同一个原号改选档案或重新核定新建内容
  assert.equal(sent.length, 1);
  assert.equal(sent[0].intent, 'createNew');
  assert.ok(h.seenModals.some((modal) => /迟到候选样品 · 500 mL · YP-/.test(modal.content)), JSON.stringify(h.seenModals));
  assert.deepEqual(h.requests()[`${workspace.memberId}:${sent[0].requestId}`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'LATE-CANDIDATE').length, 0);
  assert.equal(h.state().types.filter((type) => type.name === '迟到候选样品').length, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('every formal send persists the frozen slot before it goes out', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '冻结落盘样品', trackingNo: 'FREEZE-ON-SEND' });
  chooseNewArchive(p);
  const workspace = (await h.api.getSnapshot()).workspace;
  const realSave = h.api.saveSample;
  const persisted = [];
  let rejects = true;
  h.api.saveSample = async (...args) => {
    // 每次进入保存调用都读本机槽：这正是回包丢失后恢复时的状态
    persisted.push(h.api.readPendingCreate(workspace).requestId);
    if (rejects) {
      rejects = false;
      const error = new Error('该建档请求的原记录无法核实，请联系管理员');
      error.code = 'REJECTED';
      throw error;
    }
    return realSave(...args);
  };
  await p.submit();
  assert.equal(persisted.length, 1);
  // 普通拒绝不放开原号：同号只能原样重放，改稿要先结束原号
  const slot = h.api.readPendingCreate(workspace);
  assert.equal(slot.requestId, persisted[0]);
  assert.throws(() => h.api.savePendingCreate({ workspace, requestId: slot.requestId, intent: 'createNew', review: '', fields: { ...slot.fields, spec: '500 mL' } }), /修改前请先按原编号核对/);
  // 再次提交：先按原号核实，选「原内容重新提交」后同号重放
  h.sheets.push(0);
  await p.submit();
  h.api.saveSample = realSave;
  assert.equal(persisted.length, 2);
  assert.equal(persisted[1], persisted[0]);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'FREEZE-ON-SEND').length, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a paused deployment still lets the page verify and close an original number', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '停写收敛样品', trackingNo: 'PAUSE-RECOVER' };
  h.api.savePendingCreate({ workspace, requestId: 'create-pauserec-0001', intent: 'createNew', review: '', fields: frozen });
  const real = h.api.getSnapshot;
  h.api.getSnapshot = async () => ({ ...(await real()), createPaused: true });
  const p = h.page('sample-form');
  h.sheets.push(0);          // 原内容重新提交：停写期间不得发出
  await p.onLoad({});
  assert.match(p.data.error, /建档已暂停/);
  assert.equal(p.data.createPaused, true);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PAUSE-RECOVER').length, 0);
  assert.ok(h.api.readPendingCreate(workspace));
  // 新提交同样被挡在写槽之前
  fill(p, { name: '停写新样品', trackingNo: 'PAUSE-NEW' });
  chooseNewArchive(p);
  await p.submit();
  assert.match(p.data.error, /建档已暂停/);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PAUSE-NEW').length, 0);
  // 不离开本页：提交被停写挡下，但待核实区域的独立入口仍可再次核实并结束原号
  const reads = [];
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = (...args) => { reads.push(args[0]); return realRead(...args); };
  h.sheets.push(2);          // 核实后选「稍后处理」
  await p.verifyPending();
  assert.deepEqual(reads, ['create-pauserec-0001']);
  assert.ok(h.api.readPendingCreate(workspace));
  h.modals.push({ confirm: true });
  await p.endPending();
  h.api.getCreateRequestResult = realRead;
  h.api.getSnapshot = real;
  assert.deepEqual(h.requests()[`${workspace.memberId}:create-pauserec-0001`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.equal(h.state().samples.length, 1);
});

// —— 复评 01a205cf-f4c7：回包落地前的归属与终态形状、普通拒绝后的冻结、原页独立核实入口 ——

test('a reply that arrives after the account switched is never landed', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '切换后回包', trackingNo: 'SWITCH-BEFORE-REPLY' });
  chooseNewArchive(p);
  const workspace = (await h.api.getSnapshot()).workspace;
  const realSave = h.api.saveSample;
  h.api.saveSample = async (...args) => {
    const saved = await realSave(...args);   // 买手的建档已在服务端落账
    h.setOpenId(admin);                      // 回包交给页面前，账号已经切走
    return saved;
  };
  await p.submit();
  h.api.saveSample = realSave;
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'SWITCH-BEFORE-REPLY').length, 1);
  // 旧页面不得替买手清槽，也不得带着别人的身份跳转
  assert.ok(h.api.readPendingCreate(workspace), 'buyer slot kept');
  assert.deepEqual(h.navigations, []);
  assert.equal(p.data.stale, true);
  // 切回原账号也不复活：重新进入后按原编号取回原寄样，全程只有一份
  h.setOpenId(buyer);
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'SWITCH-BEFORE-REPLY').length, 1);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('a replay reply without a sample id is never landed', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '缺编号重放', trackingNo: 'REPLAY-NO-ID' };
  h.api.savePendingCreate({ workspace, requestId: 'create-noid-000001', intent: 'createNew', review: '', fields: frozen });
  const realSave = h.api.saveSample;
  h.api.saveSample = async (...args) => ({ ...(await realSave(...args)), id: undefined });
  const p = h.page('sample-form');
  h.sheets.push(0);            // 原内容重新提交
  await p.onLoad({});
  h.api.saveSample = realSave;
  // 归属与协议都对得上、服务端也真的落账了，但回包没有可用编号：不跳转、不清槽
  assert.deepEqual(h.navigations, []);
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(p.data.stale, true);
  // 重新进入后按原编号查得 committed，打开原寄样，只落这一份
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'REPLAY-NO-ID').length, 1);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('verify and seal replies without a usable sample id keep the original number', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '缺编号终态', trackingNo: 'TERMINAL-NO-ID' };
  h.api.savePendingCreate({ workspace, requestId: 'create-noidterm-01', intent: 'createNew', review: '', fields: frozen });
  const realRead = h.api.getCreateRequestResult;
  // 核实回包声称已登记却不带编号：不得据此清槽跳转
  h.api.getCreateRequestResult = async () => ({ status: 'committed', scope: workspace, createProtocol: 2 });
  const p = h.page('sample-form');
  await p.onLoad({});
  h.api.getCreateRequestResult = realRead;
  assert.deepEqual(h.navigations, []);
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(p.data.stale, true);
  // 封存回包同样缺编号：不得据此把原号关掉或当成已登记（页面已作废，重进后用独立入口结束）
  const q = h.page('sample-form');
  h.sheets.push(2);            // 重进时按原号核实：先选「稍后处理」
  await q.onLoad({});
  const realSeal = h.api.sealCreateRequest;
  h.api.sealCreateRequest = async () => ({ status: 'committed', scope: workspace, createProtocol: 2 });
  h.modals.push({ confirm: true });
  await q.endPending();
  h.api.sealCreateRequest = realSeal;
  assert.deepEqual(h.navigations, []);
  assert.equal(q.data.stale, true);
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(h.requests()[`${workspace.memberId}:create-noidterm-01`], undefined);
});

test('an ordinary rejection after the formal send keeps the original number and parameters', async () => {
  const h = await setup();
  const state = await h.api.getSnapshot();
  const seeded = state.types.find((type) => type.name === '种子样品');
  const p = h.page('sample-form');
  await p.onLoad({});
  // 显式选用已有档案：这条路径不经过预核，正式保存前档案刚被归档
  const index = p.data.types.findIndex((type) => type.id === seeded.id);
  p.setData({ typeIndex: index, typeLabel: p.data.types[index].name, intent: 'useExisting', 'form.typeId': seeded.id });
  fill(p, { name: '种子样品', trackingNo: 'REJECTED-KEEP' });
  const realSave = h.api.saveSample;
  let first = true;
  h.api.saveSample = async (...args) => {
    if (first) { first = false; await h.run(admin, 'updateType', seeded.id, { archived: true }); }
    return realSave(...args);
  };
  await p.submit();
  // 服务端只拒绝了这一次调用：真实 handler 没有落账
  assert.match(p.data.error, /已归档/);
  const slot = h.api.readPendingCreate(state.workspace);
  assert.equal(slot.intent, 'useExisting');
  assert.equal(slot.requestId, p.data.pending.requestId);
  assert.equal(h.requests()[`${state.workspace.memberId}:${slot.requestId}`], undefined);
  // 本机不因这次零写入解开冻结：同号改意图或改内容都要先结束原号
  assert.throws(() => h.api.savePendingCreate({ workspace: state.workspace, requestId: slot.requestId, intent: 'createNew', review: '', fields: { ...slot.fields, typeId: '', spec: '500 mL' } }), /修改前请先按原编号核对/);
  const before = h.state().samples.length;
  p.setData({ intent: 'createNew', 'form.typeId': '', 'form.spec': '500 mL' });
  h.sheets.push(2);            // 核实后选「稍后处理」
  await p.submit();
  assert.equal(h.state().samples.length, before);
  assert.ok(h.api.readPendingCreate(state.workspace));
  // 结束原号之后才用新编号落账
  h.modals.push({ confirm: true });
  await p.endPending();
  assert.deepEqual(h.requests()[`${state.workspace.memberId}:${slot.requestId}`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  h.api.saveSample = realSave;
  p.setData({ intent: 'createNew', 'form.typeId': '' });
  fill(p, { name: '种子样品', trackingNo: 'REJECTED-KEEP', spec: '500 mL' });
  p.setData({ intent: 'createNew', 'form.typeId': '' });
  h.sheets.push(0);            // 同名档案已归档：确认继续新建
  await p.submit();
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'REJECTED-KEEP').length, 1);
  assert.equal(h.api.readPendingMarker().exists, false);
});

// —— 复评 01a205e3-298f：按动作限定回包形状、编辑保存不碰建档槽、令牌冻结、同页串行与迟到核实 ——

// 让出足够多轮微任务：页面动作在真实 handler 上要经过多次 await 才会停在注入的闸门处
const settle = async (rounds = 4) => { for (let i = 0; i < rounds; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('the pre-flight only continues on its explicit pass reply', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '预核未知回包', trackingNo: 'PREFLIGHT-UNKNOWN' });
  chooseNewArchive(p);
  const realReview = h.api.reviewCreate;
  const realSave = h.api.saveSample;
  let reviews = 0;
  let sends = 0;
  h.api.reviewCreate = async (...args) => {
    reviews += 1;
    // 真实 handler 的预核回包只把状态换成不认识的一档：既不是通过，也不是候选或终态
    return { ...(await realReview(...args)), status: 'approved' };
  };
  h.api.saveSample = (...args) => { sends += 1; return realSave(...args); };
  await p.submit();
  h.api.reviewCreate = realReview;
  h.api.saveSample = realSave;
  // 未知状态不算预核通过：不得绕过预核直接正式提交
  assert.equal(reviews, 1);
  assert.equal(sends, 0);
  assert.equal(p.data.stale, true);
  assert.ok(h.notifications.some((title) => /回包无法核对/.test(title)), JSON.stringify(h.notifications));
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PREFLIGHT-UNKNOWN').length, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
});

test('a sealed reply that also carries a sample id keeps the original number', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '矛盾终态', trackingNo: 'SEAL-WITH-ID' };
  h.api.savePendingCreate({ workspace, requestId: 'create-sealid-000001', intent: 'createNew', review: '', fields: frozen });
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async (...args) => {
    // 真实 handler 的核实：该原号没有任何终态；回包被拼成同时带封存与样品编号的矛盾形状
    const reply = await realRead(...args);
    return { ...reply, status: 'rejectedFinal', id: h.state().samples[0].id };
  };
  const p = h.page('sample-form');
  await p.onLoad({});
  h.api.getCreateRequestResult = realRead;
  // 既不清槽也不当成封存放行：服务端仍无该原号的终态
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(h.requests()[`${workspace.memberId}:create-sealid-000001`], undefined);
  assert.deepEqual(h.navigations, []);
  assert.equal(p.data.stale, true);
  // 重进后按真实回包核实：仍停在同一原号上，没有被当成「已结束」
  const q = h.page('sample-form');
  h.sheets.push(2);
  await q.onLoad({});
  assert.equal(q.data.pending.requestId, 'create-sealid-000001');
  assert.ok(h.api.readPendingCreate(workspace));
});

test('saving an edit never clears an unrelated pending creation slot', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const own = await h.run(buyer, 'saveSample', { ...fields, name: '在办寄样', trackingNo: 'OWN-EDIT-1' }, '', 'create-owned-00001', { intent: 'createNew' });
  h.api.savePendingCreate({ workspace, requestId: 'create-edit-0000001', intent: 'createNew', review: '', fields: { ...fields, name: '待核实样品', trackingNo: 'EDITED-UNRELATED' } });
  const reads = [];
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = (...args) => { reads.push(args[0]); return realRead(...args); };
  const p = h.page('sample-form');
  await p.onLoad({ id: own.id });
  h.api.getCreateRequestResult = realRead;
  // 建档槽只属于新增页：编辑既有寄样时不展示、不按原号核实，只提示到新增页处理
  assert.equal(p.data.pending, null);
  assert.match(p.data.pendingHint, /新增样品/);
  assert.deepEqual(reads, []);
  // 编辑另一笔既有寄样并正常保存：与建档无关，不得清掉那笔待核实原号
  await p.submit();
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-edit-0000001');
  assert.equal(h.requests()[`${workspace.memberId}:create-edit-0000001`], undefined);
  assert.equal(h.navigations.at(-1), `/pages/sample-detail/index?id=${own.id}&saved=1`);
});

test('the review token belongs to the frozen slot parameters', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '令牌冻结', trackingNo: 'TOKEN-FROZEN' };
  const first = 'a'.repeat(64);
  h.api.savePendingCreate({ workspace, requestId: 'create-token-000001', intent: 'createNew', review: first, fields: frozen });
  // 同号、同字段、同意图但换核对令牌：等于把已发出的原号指向另一份核对结果，本机拒绝
  assert.throws(
    () => h.api.savePendingCreate({ workspace, requestId: 'create-token-000001', intent: 'createNew', review: 'b'.repeat(64), fields: frozen }),
    /修改前请先按原编号核对/,
  );
  assert.equal(h.api.readPendingCreate(workspace).review, first);
});

test('a late verification never clears the number that replaced it nor creates a second shipment', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  h.api.savePendingCreate({ workspace, requestId: 'create-lateA-000001', intent: 'createNew', review: '', fields: { ...fields, name: '迟到核实A', trackingNo: 'LATE-A' } });
  const p = h.page('sample-form');
  h.sheets.push(2);            // 打开时按原号核实：先选「稍后处理」
  await p.onLoad({});
  assert.equal(p.data.pending.requestId, 'create-lateA-000001');
  // A 的核实被服务端拖住：期间同页不得再发起结束或新提交
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async (...args) => { await gate; return realRead(...args); };
  const verifying = p.verifyPending();
  await settle();
  assert.equal(p.busy, true);
  const before = h.state().samples.length;
  fill(p, { name: '迟到核实B', trackingNo: 'LATE-B' });
  chooseNewArchive(p);
  await p.endPending();
  await p.submit();
  assert.ok(h.notifications.filter((title) => /上一个操作仍在进行/.test(title)).length >= 2, JSON.stringify(h.notifications));
  assert.equal(h.state().samples.length, before);
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-lateA-000001');
  // 复现复审探针的页面状态：A 的槽已被另一笔 B 取代（串行化已挡住这条路径，绑定仍须兜住）
  h.api.clearPendingCreate(p.data.pending.scope, 'create-lateA-000001');
  const replaced = h.api.savePendingCreate({ workspace, requestId: 'create-lateB-000001', intent: 'createNew', review: '', fields: { ...fields, name: '迟到核实B', trackingNo: 'LATE-B' } });
  p.setData({ pending: replaced, requestId: replaced.requestId });
  // 服务端另一条路径把 A 真的封存：迟到的那次核实会拿到真实 rejectedFinal
  const sealed = await h.call(buyer, 'sealCreateRequest', 'create-lateA-000001', workspace);
  assert.equal(sealed.ok, true);
  release();
  await verifying;
  // A 的回包不得清掉 B 的槽，也不得凭空补建第二份寄样
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-lateB-000001');
  assert.equal(p.data.pending.requestId, 'create-lateB-000001');
  assert.deepEqual(h.requests()[`${workspace.memberId}:create-lateA-000001`], { status: 'rejectedFinal', reason: 'closedBeforeCommit' });
  assert.equal(h.requests()[`${workspace.memberId}:create-lateB-000001`], undefined);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'LATE-B').length, 0);
  assert.deepEqual(h.navigations, []);
  assert.ok(h.notifications.some((title) => /不属于当前这一轮/.test(title)), JSON.stringify(h.notifications));
});

test('a page invalidated by an account switch never recovers its entries when the account returns', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  h.api.savePendingCreate({ workspace, requestId: 'create-stale-000001', intent: 'createNew', review: '', fields: { ...fields, name: '作废页', trackingNo: 'STALE-PAGE' } });
  const p = h.page('sample-form');
  h.sheets.push(2);
  await p.onLoad({});
  h.setOpenId(admin);
  fill(p, { name: '作废页', trackingNo: 'STALE-PAGE' });
  chooseNewArchive(p);
  await p.submit();
  assert.equal(p.data.stale, true);
  // 切回原账号也不恢复操作：核实、结束与提交三个入口都要求退出重进
  h.setOpenId(buyer);
  const reads = [];
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = (...args) => { reads.push(args[0]); return realRead(...args); };
  const realSeal = h.api.sealCreateRequest;
  let seals = 0;
  h.api.sealCreateRequest = (...args) => { seals += 1; return realSeal(...args); };
  h.modals.push({ confirm: true });
  await p.verifyPending();
  await p.endPending();
  await p.submit();
  h.api.getCreateRequestResult = realRead;
  h.api.sealCreateRequest = realSeal;
  assert.deepEqual(reads, []);
  assert.equal(seals, 0);
  assert.ok(h.api.readPendingCreate(workspace));
  assert.equal(h.requests()[`${workspace.memberId}:create-stale-000001`], undefined);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'STALE-PAGE').length, 0);
  assert.match(p.data.error, /已变化/);
});

// —— 复评 01a205f2-0744：正式保存／重放回包白名单、编辑页不接管其他寄样、卸载与服务端 SCOPE ——

test('a formal save only lands a whitelisted sample reply', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '未知保存回包', trackingNo: 'SAVE-UNKNOWN' });
  chooseNewArchive(p);
  const realSave = h.api.saveSample;
  h.api.saveSample = async (...args) => {
    // 真实 handler 已落账，只有状态被换成不认识的一档：寄样本体白名单之外的形状不算落地
    const reply = await realSave(...args);
    return args[1] ? reply : { ...reply, status: 'approved' };
  };
  await p.submit();
  h.api.saveSample = realSave;
  // 未知形状：不清槽、不跳转，按无法核对作废本页
  assert.equal(p.data.stale, true);
  assert.equal(h.api.readPendingCreate(workspace).requestId, p.data.pending.requestId);
  assert.deepEqual(h.navigations, []);
  assert.ok(h.notifications.some((title) => /回包无法核对/.test(title)), JSON.stringify(h.notifications));
  // 服务端其实已落账：重进后按真实回包取回同一笔，不会因为这次未落地多建一份
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'SAVE-UNKNOWN').length, 1);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('a replay reply outside the sample whitelist keeps the original number', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const frozen = { ...fields, name: '重放未知回包', trackingNo: 'REPLAY-UNKNOWN' };
  h.api.savePendingCreate({ workspace, requestId: 'create-replay-000001', intent: 'createNew', review: '', fields: frozen });
  const realSave = h.api.saveSample;
  h.api.saveSample = async (...args) => {
    // 冻结重放走同一条保存入口与同一份白名单：未知状态同样不算落地
    const reply = await realSave(...args);
    return args[1] ? reply : { ...reply, status: 'sealed' };
  };
  const p = h.page('sample-form');
  h.sheets.push(0);            // 打开时按原号核实：原内容重新提交
  await p.onLoad({});
  h.api.saveSample = realSave;
  assert.equal(p.data.stale, true);
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-replay-000001');
  assert.deepEqual(h.navigations, []);
  assert.ok(h.notifications.some((title) => /回包无法核对/.test(title)), JSON.stringify(h.notifications));
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'REPLAY-UNKNOWN').length, 1);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('opening an edit page never takes over a landed pending creation', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const own = await h.run(buyer, 'saveSample', { ...fields, name: '在办寄样', trackingNo: 'EDIT-HOST' }, '', 'create-owned-00002', { intent: 'createNew' });
  // B 已落盘并发出、服务端已落账，但回包丢失：本机留着它的原号
  const sent = { ...fields, name: '已落账B', trackingNo: 'LANDED-B' };
  h.api.savePendingCreate({ workspace, requestId: 'create-landedB-0001', intent: 'createNew', review: '', fields: sent });
  await h.run(buyer, 'saveSample', sent, '', 'create-landedB-0001', { intent: 'createNew' });
  const reads = [];
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = (...args) => { reads.push(args[0]); return realRead(...args); };
  const p = h.page('sample-form');
  await p.onLoad({ id: own.id });
  h.api.getCreateRequestResult = realRead;
  // 编辑页既不按原号核实 B，也不把页面换成 B 或跳到 B 的详情
  assert.deepEqual(reads, []);
  assert.equal(p.data.id, own.id);
  assert.equal(p.data.form.trackingNo, 'EDIT-HOST');
  assert.deepEqual(h.navigations, []);
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-landedB-0001');
  // 正常保存 A 后 B 的槽仍原样保留；回到新增页仍能按原号取回 B，且只有一份
  await p.submit();
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-landedB-0001');
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.match(h.navigations.at(-1), new RegExp(h.state().samples.find((sample) => sample.trackingNo === 'LANDED-B').id));
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'LANDED-B').length, 1);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('a reply that arrives after the page unloaded never redirects', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const sent = { ...fields, name: '退出后回包', trackingNo: 'UNLOADED-REPLY' };
  h.api.savePendingCreate({ workspace, requestId: 'create-unload-000001', intent: 'createNew', review: '', fields: sent });
  await h.run(buyer, 'saveSample', sent, '', 'create-unload-000001', { intent: 'createNew' });
  // 核实的成功回包被拖住：期间用户返回、页面已退出
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async (...args) => { await gate; return realRead(...args); };
  const p = h.page('sample-form');
  const loading = p.onLoad({});
  await settle();
  p.onUnload();
  release();
  await loading;
  h.api.getCreateRequestResult = realRead;
  // 已退出的页面不再清槽、不再跳转，也不在别的页面上弹提示
  assert.deepEqual(h.navigations, []);
  assert.equal(p.data.id, '');
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-unload-000001');
  assert.deepEqual(h.notifications, []);
  // 重进后按原号取回这笔已登记的寄样，不会多建
  const q = h.page('sample-form');
  await q.onLoad({});
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'UNLOADED-REPLY').length, 1);
  assert.match(h.navigations.at(-1), /sample-detail/);
  assert.equal(h.api.readPendingCreate(workspace), null);
});

test('a server scope change on the pre-flight invalidates the page', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '预核范围失效', trackingNo: 'PREFLIGHT-SCOPE' });
  chooseNewArchive(p);
  const realReview = h.api.reviewCreate;
  h.api.reviewCreate = async (...args) => {
    // 范围确认之后、请求发出之前账号变化：真实 handler 按新账号比对，回 SCOPE
    h.setOpenId(admin);
    return realReview(...args);
  };
  const before = h.state().samples.length;
  await p.submit();
  h.api.reviewCreate = realReview;
  assert.equal(p.data.stale, true);
  assert.match(p.data.error, /已变化/);
  // 切回原账号也不恢复操作：提交、核实与结束三个入口都不再发出任何请求
  h.setOpenId(buyer);
  const revision = h.doc().revision;
  h.modals.push({ confirm: true });
  await p.submit();
  await p.verifyPending();
  await p.endPending();
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.length, before);
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'PREFLIGHT-SCOPE').length, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.deepEqual(h.navigations, []);
});

test('a server scope change on the read exit invalidates the page', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  h.api.savePendingCreate({ workspace, requestId: 'create-readscope-00001', intent: 'createNew', review: '', fields: { ...fields, name: '核实范围失效', trackingNo: 'READ-SCOPE' } });
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async (...args) => {
    // 只读核实的范围也由服务端判定：账号变化后真实 handler 回 SCOPE
    h.setOpenId(admin);
    return realRead(...args);
  };
  const p = h.page('sample-form');
  await p.onLoad({});
  h.api.getCreateRequestResult = realRead;
  assert.equal(p.data.stale, true);
  // 切回原账号也不恢复：三个入口都不再发出请求，原号原样保留
  h.setOpenId(buyer);
  const revision = h.doc().revision;
  const reads = [];
  h.api.getCreateRequestResult = (...args) => { reads.push(args[0]); return realRead(...args); };
  let seals = 0;
  const realSeal = h.api.sealCreateRequest;
  h.api.sealCreateRequest = (...args) => { seals += 1; return realSeal(...args); };
  h.modals.push({ confirm: true });
  await p.verifyPending();
  await p.endPending();
  await p.submit();
  h.api.getCreateRequestResult = realRead;
  h.api.sealCreateRequest = realSeal;
  assert.deepEqual(reads, []);
  assert.equal(seals, 0);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-readscope-00001');
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'READ-SCOPE').length, 0);
  assert.deepEqual(h.navigations, []);
});

// —— 复评 01a20623-60fc：草稿清理后导航、最后一次范围快照后提交、卸载后的失败反馈、编辑页只读索引 ——

test('a reply that arrives after the draft cleanup never redirects', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const sent = { ...fields, name: '草稿清理后退出', trackingNo: 'UNLOAD-AFTER-DRAFT' };
  h.api.savePendingCreate({ workspace, requestId: 'create-unload-000002', intent: 'createNew', review: '', fields: sent });
  await h.run(buyer, 'saveSample', sent, '', 'create-unload-000002', { intent: 'createNew' });
  // 入口检查已经通过，真正被拖住的是草稿清理里的快照，而导航发生在这段等待之后
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realClear = h.api.clearDraft;
  const realSnapshot = h.api.getSnapshot;
  h.api.clearDraft = async () => {
    h.api.getSnapshot = async () => { await gate; return realSnapshot(); };
    try { return await realClear(); } finally { h.api.getSnapshot = realSnapshot; }
  };
  const p = h.page('sample-form');
  const loading = p.onLoad({});
  await settle();
  p.onUnload();
  release();
  await loading;
  h.api.clearDraft = realClear;
  // 已退出的页面不再导航、不再提示，也不把页面状态改成另一个寄样
  assert.deepEqual(h.navigations, []);
  assert.deepEqual(h.notifications, []);
  assert.equal(p.data.id, '');
  // 寄样本身只有一份：这次未跳转没有造成第二次写入
  assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'UNLOAD-AFTER-DRAFT').length, 1);
});

test('a page that unloads during the last scope snapshot never sends the save', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '快照后退出', trackingNo: 'UNLOAD-BEFORE-SAVE' });
  chooseNewArchive(p);
  // 预核回包被消费之后、正式保存之前的那次范围快照被拖住
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let hold = 0; let gated = false;
  const realSnapshot = h.api.getSnapshot;
  // 预核回包先被 acceptReply 消费一次快照，紧接着 send 自己再确认一次：真正卡住的是第二次
  h.api.getSnapshot = async () => {
    if (hold > 0 && --hold === 0) {
      gated = true;
      await gate;
      return { ...await realSnapshot(), createProtocol: 0 };
    }
    return realSnapshot();
  };
  const realReview = h.api.reviewCreate;
  const realSave = h.api.saveSample;
  let saves = 0;
  h.api.reviewCreate = async (...args) => { const reply = await realReview(...args); hold = 2; return reply; };
  h.api.saveSample = async (...args) => { saves += 1; return realSave(...args); };
  const before = h.state().samples.length;
  const submitting = p.submit();
  for (let i = 0; i < 200 && !gated; i += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.ok(gated);
  p.onUnload();
  release();
  await submitting;
  h.api.getSnapshot = realSnapshot;
  h.api.reviewCreate = realReview;
  h.api.saveSample = realSave;
  // 快照返回时页面已退出：既不写本机槽，也不发出这次保存
  assert.equal(saves, 0);
  assert.equal(h.state().samples.length, before);
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.equal(p.data.stale, false);
  assert.deepEqual(h.navigations, []);
  assert.deepEqual(h.notifications, []);
});

test('leaving during a local file read prevents the next image upload', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '读图途中返回', trackingNo: 'UNLOAD-BEFORE-UPLOAD', images: ['wxfile://fixture'] });
  chooseNewArchive(p);
  const actual = global.wx.cloud.callFunction;
  let uploads = 0;
  global.wx.cloud.callFunction = async (input) => {
    if (input.data.action === 'uploadImage') uploads += 1;
    return actual(input);
  };
  let finishRead;
  const reading = new Promise((resolve) => {
    global.wx.getFileSystemManager = () => ({
      stat({ success }) { success({ stats: { size: 3 } }); },
      readFile({ success }) { finishRead = success; resolve(); },
    });
  });
  const submitting = p.submit();
  await reading;
  p.onUnload();
  finishRead({ data: 'fixture' });
  await submitting;
  assert.equal(uploads, 0);
  assert.equal(h.api.readPendingMarker().exists, false);
  assert.deepEqual(h.notifications, []);
});

test('a read exit that fails after the page unloaded reports nothing', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  h.api.savePendingCreate({ workspace, requestId: 'create-readfail-0001', intent: 'createNew', review: '', fields: { ...fields, name: '核实失败', trackingNo: 'READ-FAIL' } });
  // 只读核实被拖住：期间用户返回，放行后这次查询以网络拒绝收场
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realRead = h.api.getCreateRequestResult;
  h.api.getCreateRequestResult = async (...args) => { await gate; return realRead(...args); };
  const p = h.page('sample-form');
  const loading = p.onLoad({});
  await settle();
  h.online(false);
  p.onUnload();
  release();
  await loading;
  h.api.getCreateRequestResult = realRead;
  // 失败出口按页面有效性收敛：旧页不再弹提示，原号原样保留
  assert.deepEqual(h.notifications, []);
  assert.equal(h.api.readPendingCreate(workspace).requestId, 'create-readfail-0001');
});

test('a save that fails after the page unloaded reports nothing', async () => {
  const h = await setup();
  const own = await h.run(buyer, 'saveSample', { ...fields, name: '在办寄样', trackingNo: 'EDIT-FAIL' }, '', 'create-owned-00004', { intent: 'createNew' });
  const p = h.page('sample-form');
  await p.onLoad({ id: own.id });
  // 编辑保存被拖住：期间用户返回，放行后这次保存以网络拒绝收场
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realSave = h.api.saveSample;
  h.api.saveSample = async () => { await gate; throw new Error('无法连接云仓库，请检查网络后重试'); };
  const submitting = p.submit();
  await settle();
  p.onUnload();
  release();
  await submitting;
  h.api.saveSample = realSave;
  // 失败出口按页面有效性收敛：旧页面既不弹提示，也不再写页面状态（saving 停在进入时的那一次）
  assert.deepEqual(h.notifications, []);
  assert.equal(p.data.error, '');
  assert.equal(p.data.saving, true);
});

test('a draft save that finishes after the page unloaded changes nothing', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  fill(p, { name: '退出前存草稿', trackingNo: 'DRAFT-UNLOAD' });
  // 写草稿要先取一次快照：卡住这一步，期间用户返回
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realSave = h.api.saveDraft;
  h.api.saveDraft = async (form) => { await gate; return realSave(form); };
  const leaveHints = [];
  const realDisable = global.wx.disableAlertBeforeUnload;
  global.wx.disableAlertBeforeUnload = () => { leaveHints.push('off'); };
  const saving = p.saveDraft();
  p.onUnload();
  release();
  await saving;
  h.api.saveDraft = realSave;
  global.wx.disableAlertBeforeUnload = realDisable;
  // 已退出：不弹提示，也不改下一个页面的离开提示；草稿本身照样已经写在本机
  assert.deepEqual(h.notifications, []);
  assert.deepEqual(leaveHints, []);
  assert.equal(p.dirty, undefined);
  assert.ok(h.store.has([...h.store.keys()].find((key) => key.startsWith('senche.cloud.draft.'))));
});

test('an image selection that fails after the page unloaded reports nothing', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  // 图片落盘被卡住，期间用户返回，放行后这一步以写盘失败收场
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realMedia = global.wx.chooseMedia;
  const realFiles = global.wx.getFileSystemManager;
  const realEnable = global.wx.enableAlertBeforeUnload;
  const leaveHints = [];
  global.wx.enableAlertBeforeUnload = () => { leaveHints.push('on'); };
  global.wx.chooseMedia = ({ success }) => success({ tempFiles: [{ tempFilePath: 'tmp://a.png' }] });
  global.wx.getFileSystemManager = () => ({ saveFile: ({ fail }) => { gate.then(() => fail(new Error('磁盘空间不足'))); } });
  p.chooseImages();
  await settle();
  p.onUnload();
  release();
  await settle();
  global.wx.chooseMedia = realMedia;
  global.wx.getFileSystemManager = realFiles;
  global.wx.enableAlertBeforeUnload = realEnable;
  // 已退出：失败不再提示，也不再给下一个页面装离开提示
  assert.deepEqual(h.notifications, []);
  assert.deepEqual(leaveHints, []);
  assert.deepEqual(p.data.form.images, []);
});

test('an image selection that lands after the page unloaded is dropped', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  // 图片落盘成功但比用页面返回慢：落盘后不得再往已卸载的页面写图，也不得改下一个页面的离开提示
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const realMedia = global.wx.chooseMedia;
  const realFiles = global.wx.getFileSystemManager;
  const realEnable = global.wx.enableAlertBeforeUnload;
  const leaveHints = [];
  global.wx.enableAlertBeforeUnload = () => { leaveHints.push('on'); };
  global.wx.chooseMedia = ({ success }) => success({ tempFiles: [{ tempFilePath: 'tmp://b.png' }] });
  global.wx.getFileSystemManager = () => ({ saveFile: ({ success }) => { gate.then(() => success({ savedFilePath: 'saved://b.png' })); } });
  p.chooseImages();
  await settle();
  p.onUnload();
  release();
  await settle();
  global.wx.chooseMedia = realMedia;
  global.wx.getFileSystemManager = realFiles;
  global.wx.enableAlertBeforeUnload = realEnable;
  assert.deepEqual(p.data.form.images, []);
  assert.deepEqual(leaveHints, []);
  assert.deepEqual(h.notifications, []);
});

test('the edit page only asks the index whether a pending creation exists', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const own = await h.run(buyer, 'saveSample', { ...fields, name: '在办寄样', trackingNo: 'INDEX-EDIT' }, '', 'create-owned-00005', { intent: 'createNew' });
  h.api.savePendingCreate({ workspace, requestId: 'create-index-000001', intent: 'createNew', review: '', fields: { ...fields, name: '存在性', trackingNo: 'INDEX-PENDING' } });
  const reads = [];
  const realGet = global.wx.getStorageSync;
  global.wx.getStorageSync = (key) => { reads.push(key); return realGet(key); };
  const p = h.page('sample-form');
  await p.onLoad({ id: own.id });
  global.wx.getStorageSync = realGet;
  // 存在性提示只按索引回答：编辑页不再逐条打开槽内容，也就读不到另一笔待核实提交
  assert.match(p.data.pendingHint, /新增样品/);
  assert.ok(reads.includes('senche.cloud.pending.index'), JSON.stringify(reads));
  assert.deepEqual(reads.filter((key) => key.startsWith('senche.cloud.pending.') && !key.endsWith('.index')), []);
  assert.equal(p.data.id, own.id);
  assert.equal(p.data.pending, null);
});

test('a form cannot read, overwrite or clear a different account’s local draft after a switch', async () => {
  const h = await setup();
  const page = h.page('sample-form');
  await page.onLoad({});
  fill(page, { name: '买手的标签照片', imageKinds: ['标签'], images: [photo] });
  h.setOpenId(admin);
  const adminDraft = { name: '管理员自己的草稿', images: [] };
  await h.api.saveDraft(adminDraft, await h.api.getSnapshot());

  await page.saveDraft();
  assert.match(page.data.error, /账号或工作区已变化/);
  assert.equal(page.data.stale, true);
  await assert.rejects(h.api.getDraft(page.data), { code: 'SCOPE' });
  await assert.rejects(h.api.clearDraft(page.data), { code: 'SCOPE' });
  assert.deepEqual(await h.api.getDraft(), adminDraft);

  h.setOpenId(buyer);
  await page.saveDraft();
  assert.equal(await h.api.getDraft(), null);
  const fresh = h.page('sample-form');
  await fresh.onLoad({});
  fill(fresh, { name: '重新进入后保存', imageKinds: ['标签'], images: [photo] });
  await fresh.saveDraft();
  assert.deepEqual((await h.api.getDraft()).imageKinds, ['标签']);
  const otherWorkspace = { ...page.data, workspace: { ...page.data.workspace, id: 'different-workspace' } };
  await assert.rejects(h.api.getDraft(otherWorkspace), { code: 'SCOPE' });
});

for (const offline of [false, true]) {
  test(`account switch during draft cleanup preserves the other draft and blocks QR navigation (offline=${offline})`, async () => {
    const h = await setup();
    h.setOpenId(admin);
    await h.api.saveDraft({ name: '保留管理员草稿' }, await h.api.getSnapshot());
    h.setOpenId(buyer);
    const page = h.page('sample-form');
    await page.onLoad({});
    fill(page, { name: '已登记后换账号', trackingNo: 'DRAFT-CLEANUP-SWITCH' });
    chooseNewArchive(page);
    const clear = h.api.clearDraft;
    h.api.clearDraft = (expected) => {
      h.setOpenId(admin);
      h.online(!offline);
      return clear(expected);
    };
    await page.submit();
    assert.equal(h.state().samples.filter((sample) => sample.trackingNo === 'DRAFT-CLEANUP-SWITCH').length, 1);
    assert.deepEqual(h.navigations, []);
    assert.equal(page.data.stale, true);
    assert.match(page.data.error, /样品已保存/);
    h.online(true);
    assert.deepEqual(await h.api.getDraft(), { name: '保留管理员草稿' });
  });
}

test('a local draft deletion failure still opens the QR after ownership has been verified', async () => {
  const h = await setup();
  const page = h.page('sample-form');
  await page.onLoad({});
  fill(page, { name: '已验身份的本地清理失败', trackingNo: 'DRAFT-DELETE-LOCAL' });
  chooseNewArchive(page);
  const remove = global.wx.removeStorageSync;
  global.wx.removeStorageSync = (key) => {
    if (key.startsWith('senche.cloud.draft.')) throw Error('local storage failure');
    return remove(key);
  };
  await page.submit();
  const saved = h.state().samples.find((row) => row.trackingNo === 'DRAFT-DELETE-LOCAL');
  assert.ok(saved);
  assert.deepEqual(h.navigations, [`/pages/sample-detail/index?id=${saved.id}&saved=created`]);
  assert.equal(page.data.stale, false);
});

test('a cached private draft is projected and scrubbed on disk when its original member loses sensitive viewing', async () => {
  const h = await setup(); h.setOpenId(admin);
  const state = await h.api.getSnapshot();
  let allowed = true;
  h.api.getSnapshot = async () => ({ ...state, user:{...state.user,sensitiveView:allowed} });
  const draft = { name:'普通标题', brand:'未保存品牌', cost:'旧成本', contact:'旧联系人', sensitiveVisible:true,
    sheet:{name:'旧保密文件.pdf',visibility:'admin'}, sheetChange:{op:'replace',name:'旧选择.pdf',visibility:'admin'} };
  await h.api.saveDraft(draft,state);
  assert.deepEqual(await h.api.getDraft(state),draft);
  allowed = false;
  const current = await h.api.getDraft(state);
  assert.deepEqual(current,{name:'普通标题',brand:'未保存品牌',sensitiveVisible:false});
  const key = [...h.store.keys()].find(k => k.startsWith('senche.cloud.draft.'));
  assert.deepEqual(h.store.get(key), current);
  await h.api.saveDraft({...draft,brand:'普通品牌更新'},state);
  assert.equal(h.store.get(key).cost,undefined);
  assert.equal(h.store.get(key).brand,'普通品牌更新');
});

test('a buyer can retry the same signed private upload without rendering the frozen attachment', async () => {
  const h = await setup({ SENCHE_WAREHOUSE_SIGNING_KEY: 'frozen-sheet-fixture' });
  global.wx.getFileSystemManager = () => ({readFile: options => options.success({data: Buffer.from('%PDF-1.4').toString('base64')})});
  const p = h.page('sample-form'); await p.onLoad({});
  fill(p, { name:'附件重试', trackingNo:'FROZEN-SHEET', sheetChange:{op:'replace',visibility:'admin',name:'仅管理员.pdf',path:'/sample.pdf'} });
  chooseNewArchive(p);
  const originalSave = h.api.saveSample;
  let first;
  h.api.saveSample = async (...args) => { first = structuredClone(args); throw new Error('网络超时'); };
  await p.submit();
  assert.ok(first?.[0].sheetChange.ticket);
  assert.equal(p.data.pending.fields,undefined);
  assert.equal(h.api.readPendingCreate(p.data.workspace).submittedAsBuyer,true);
  const sent = [];
  h.api.saveSample = (...args) => { sent.push(structuredClone(args)); return originalSave(...args); };
  h.setOpenId(admin); const other = h.page('sample-form'); await other.onLoad({});
  assert.equal(other.data.pending,null); assert.equal(sent.length,0);
  h.setOpenId(buyer); h.sheets.push(0);
  const resumed = h.page('sample-form'); await resumed.onLoad({});
  assert.deepEqual(sent,[first]);
  assert.equal(h.state().samples.filter(row => row.trackingNo === 'FROZEN-SHEET').length,1);
  assert.equal(h.api.readPendingMarker().exists,false);
  assert.equal(JSON.stringify(resumed.data).includes('仅管理员.pdf'),false);
});

test('buyer replay refuses confidential values, publishing and unproven attachment provenance', async () => {
  const h = await setup();
  const workspace = (await h.api.getSnapshot()).workspace;
  const change = {op:'replace',visibility:'admin',name:'保密原件.pdf',fileId:'cloud://test',ticket:'example'};
  const samples = [
    {submittedAsBuyer:true, fields:{cost:'19',sheetChange:change}},
    {submittedAsBuyer:true, fields:{cost:0,sheetChange:change}},
    {submittedAsBuyer:true, fields:{contact:'保密联系人',sheetChange:change}},
    {submittedAsBuyer:true, fields:{sheetChange:{...change,visibility:'public'}}},
    {submittedAsBuyer:true, fields:{sheetChange:{op:'visibility',visibility:'public'}}},
    {submittedAsBuyer:false, fields:{sheetChange:change}},
    {fields:{sheetChange:change}},
  ];
  for (const item of samples) {
    const slot = h.api.savePendingCreate({workspace,requestId:'create-guard-sheet-01',intent:'createNew',...item});
    h.sheets.push(0);
    let sent = false; h.api.saveSample = () => {sent = true;};
    const p = h.page('sample-form'); await p.onLoad({});
    assert.equal(p.data.pending.fields,undefined);
    assert.equal(sent,false); assert.ok(h.notifications.some(message => /原提交含当前不可查看/.test(message)));
    h.api.clearPendingCreate(slot.scope,slot.requestId);
  }
});

test('运单扫码只回填当前可编辑表单；取消、错码与相机异常保留手输值', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  const type = (value) => p.input({ currentTarget: { dataset: { field: 'trackingNo' } }, detail: { value } });
  type('MANUAL-7');
  p.dirty = false;
  global.wx.scanCode = ({ fail }) => fail({ errMsg: 'scanCode:fail cancel' });
  const count = h.notifications.length;
  await p.scanTrackingNo();
  assert.equal(h.notifications.length, count);
  assert.equal(p.data.form.trackingNo, 'MANUAL-7');
  for (const result of ['', 'senche://sample/1234', '中文内容', '1'.repeat(41)]) {
    global.wx.scanCode = ({ success }) => success({ result });
    await p.scanTrackingNo();
    assert.match(h.notifications.at(-1), /未识别到运单号/);
    assert.equal(p.data.form.trackingNo, 'MANUAL-7');
  }
  global.wx.scanCode = ({ fail }) => fail({ errMsg: 'scanCode:fail camera permission denied' });
  await p.scanTrackingNo();
  assert.match(h.notifications.at(-1), /扫码失败/);
  assert.equal(p.data.form.trackingNo, 'MANUAL-7');
  assert.equal(p.dirty, false);
  global.wx.scanCode = ({ success, scanType }) => {
    assert.deepEqual(scanType, ['barCode', 'qrCode']);
    success({ result: ' sf 01234000 ' });
  };
  await p.scanTrackingNo();
  assert.equal(p.data.form.trackingNo, 'SF01234000');
  assert.equal(p.dirty, true);
  type('MANUAL-8');
  assert.equal(p.data.form.trackingNo, 'MANUAL-8');
});

test('运单扫码返回时核验会话，不覆盖更新的手填值或写入锁定字段', async () => {
  const h = await setup();
  const p = h.page('sample-form');
  await p.onLoad({});
  let finish;
  let opened = 0;
  global.wx.scanCode = ({ success }) => { opened++; finish = () => success({ result: 'YT00123' }); };
  const first = p.scanTrackingNo();
  await p.scanTrackingNo();
  assert.equal(opened, 1);
  p.setData({ 'form.trackingNo': 'MANUAL-2' });
  finish();
  await first;
  assert.equal(p.data.form.trackingNo, 'MANUAL-2');
  const returning = p.scanTrackingNo();
  p.onHide();
  finish();
  await Promise.resolve();
  assert.equal(p.data.form.trackingNo, 'MANUAL-2');
  await p.onShow();
  await returning;
  assert.equal(p.data.form.trackingNo, 'YT00123');
  p.setData({ 'form.trackingNo': 'KEEP-4' });
  const stale = p.scanTrackingNo();
  p.setData({ user: { ...p.data.user, id: 'someone-else' } });
  finish();
  await stale;
  assert.equal(p.data.form.trackingNo, 'KEEP-4');
  p.setData({ 'form.trackingNo': 'KEEP-5', locked: true });
  await p.scanTrackingNo();
  assert.equal(opened, 3);
  assert.equal(p.data.form.trackingNo, 'KEEP-5');
});


test('a category selection only arms the leave alert after returning from the picker to the form', async () => {
  const h = await setup();
  const form = h.page('sample-form');
  await form.onLoad({});
  let receiver;
  const previousNavigate = global.wx.navigateTo;
  const previousEnable = global.wx.enableAlertBeforeUnload;
  const alerts = [];
  let visiblePage = 'form';
  global.wx.navigateTo = options => { receiver = options.events.categoryPicked; };
  global.wx.enableAlertBeforeUnload = () => { alerts.push(visiblePage); };
  try {
    form.openCategoryPicker();
    form.onHide();
    visiblePage = 'picker';
    const state = await h.api.getSnapshot();
    const node = state.categoryNodes[0];
    receiver({ ...node, label: node.path.join(' / ') });
    assert.deepEqual(alerts, []);
    assert.equal(form.dirty, true);
    visiblePage = 'form';
    await form.onShow();
    assert.equal(form.data.form.categoryId, node.id);
    assert.deepEqual(alerts, ['form']);
  } finally {
    global.wx.navigateTo = previousNavigate;
    global.wx.enableAlertBeforeUnload = previousEnable;
  }
});

for (const [creator, next] of [[buyer, admin], [admin, buyer]]) {
  test('onsite first batch and append through the form for ' + (creator === buyer ? 'buyer then admin' : 'admin then buyer'), async () => {
    const h = await setup({ SENCHE_WAREHOUSE_SIGNING_KEY: 'onsite-sheet-fixture' });
    h.setOpenId(creator);
    const entries = [];
    global.wx.navigateTo = ({ url }) => entries.push(url);
    const home = h.page('samples');
    await home.onShow();
    home.addSample();
    const page = h.page('sample-form');
    await page.onLoad(Object.fromEntries(new URL(entries[0], 'https://test.invalid').searchParams));
    assert.equal(page.data.intent, 'createNew');
    assert.equal(page.data.form.deliveryMode, 'onsite');
    global.wx.getFileSystemManager = () => ({ readFile: options => options.success({ data: Buffer.from('%PDF-1.4').toString('base64') }) });
    fill(page, { name: '现场杯', carrier: '', trackingNo: '', quantity: '3', description: '首批专属备注',
      sheetChange: { op: 'replace', visibility: 'admin', name: '首批规格.pdf', path: '/first.pdf' } });
    await page.submit();
    const first = h.state().samples.find(s => s.name === '现场杯');
    assert.ok(first, page.data.error);
    assert.equal(first.status, 'onsite');
    assert.equal(first.parcelId, '');
    assert.equal(first.sheet.name, '首批规格.pdf');
    const qr = await h.run(creator, 'getOrCreateSampleQr', first.id);
    assert.equal(qr.created, false);
    const original = structuredClone(first);
    const parcelCount = h.state().parcels.length;
    h.setOpenId(next);
    await home.onShow();
    const event = { currentTarget: { dataset: { id: first.typeId } } };
    home.toggleStyle(event);
    home.appendBatch(event);
    const append = h.page('sample-form');
    await append.onLoad(Object.fromEntries(new URL(entries[1], 'https://test.invalid').searchParams));
    assert.equal(append.data.id, '');
    assert.equal(append.data.form.typeId, first.typeId);
    assert.equal(append.data.intent, 'useExisting');
    assert.equal(append.data.form.description, '');
    assert.equal(append.data.form.quantity, '1');
    assert.equal(append.data.form.supplier, '');
    assert.deepEqual(append.data.form.images, []);
    assert.equal(append.data.form.sheet, undefined);
    append.setData({ 'form.supplier': '第二批厂家', 'form.quantity': '4' });
    // A lost connection before dispatch can be recovered from this style's own draft.
    h.online(false);
    await append.submit();
    h.online(true);
    const retry = h.page('sample-form');
    h.modals.push({ confirm: true });
    await retry.onLoad({ typeId: first.typeId });
    assert.equal(retry.data.form.supplier, '第二批厂家');
    await retry.submit();
    const second = h.state().samples.find(s => s.typeId === first.typeId && s.id !== first.id);
    assert.ok(second, retry.data.error);
    assert.equal(second.quantity, 4);
    assert.equal(second.sheet, undefined);
    assert.notEqual(second.code, first.code);
    assert.equal(second.submitterId, (await h.run(next, 'getSnapshot')).user.id);
    assert.equal(first.submitterId, (await h.run(creator, 'getSnapshot')).user.id);
    assert.deepEqual(h.state().samples.find(s => s.id === first.id), original);
    assert.equal(h.state().parcels.length, parcelCount);
    assert.equal(h.state().units.length, 0);
    assert.equal(h.state().receipts.length, 0);
    const otherQr = await h.run(next, 'getOrCreateSampleQr', second.id);
    assert.equal(otherQr.created, false);
    assert.notEqual(otherQr.payload, qr.payload);
    assert.equal((await h.run(next, 'getOrCreateSampleQr', first.id)).payload, qr.payload);
    for (const [sampleId, label] of [[first.id, qr], [second.id, otherQr]]) {
      assert.equal((await h.run(next, 'resolveCode', label.payload)).sampleId, sampleId);
      const { sample } = await h.run(next, 'getSample', sampleId);
      assert.equal(sample.logisticsVisible, false);
      assert.equal(sample.parcel, undefined);
      assert.equal(sample.stockQuantity, 0);
      assert.equal(sample.canReceive, false);
    }
    const detail = h.page('sample-detail');
    detail.onLoad({ id: second.id, saved: 'created' });
    await detail.onShow();
    assert.equal(detail.data.qrPayload, otherQr.payload);
    assert.equal(detail.data.codeVisible, true);
    assert.ok(detail.data.tabs.every(tab => tab.value !== 'logistics'));
    assert.deepEqual(detail.data.timeline.map(node => node.title), ['现场提报 · 未入库']);
    assert.deepEqual(h.navigations, [first, second].map(s => '/pages/sample-detail/index?id=' + s.id + '&saved=created'));
  });
}

test('the first batch entry can switch to courier, require a waybill, and follow the original dispatch flow', async () => {
  const h = await setup();
  const form = h.page('sample-form');
  await form.onLoad({ first: '1' });
  form.deliveryChange({ detail: { value: 1 } });
  fill(form, { name: '邮寄首批', trackingNo: '' });
  assert.match(form.validate(), /快递单号/);
  form.setData({ 'form.trackingNo': 'SF-COURIER-73' });
  await form.submit();
  const created = h.state().samples.find(s => s.name === '邮寄首批');
  assert.equal(created.status, 'pending');
  assert.ok(created.parcelId);
  await h.run(buyer, 'shipSample', created.id);
  assert.equal((await h.run(buyer, 'getSample', created.id)).sample.status, 'transit');
});
