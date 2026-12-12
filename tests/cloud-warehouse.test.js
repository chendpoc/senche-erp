const { admitFixtureMembers, admittedFixtureDocument } = require('../scripts/demo/phone-fixture.cts');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, configuredTarget, errorResult, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler');
// Offline legacy-handler fixture; never used as a deployment target.
const demoTarget = {
  appId: 'wx0d1335302a36aa18',
  envId: 'combined-pony-d8g6eu28363d20b29',
  functionName: 'sencheWarehouseDemo',
  collection: 'senche_demo_warehouse',
  document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};
const admin = 'openid-admin-0000000000000000';
const admin2 = 'openid-admin-0000000000000002';
const buyer = 'openid-buyer-0000000000000000';
const buyer2 = 'openid-buyer2-000000000000000';
const unknown = 'openid-unknown-00000000000000';
const fields = { name: '测试杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 2, carrier: '顺丰速运', trackingNo: 'CLOUD-TEST', images: [] };

function defer() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }

function harness({ gated = false, legacyEnrollment = true, getPhoneNumber, ...adapters } = {}) {
  let doc = admittedFixtureDocument(admin);
  const gates = [];
  const control = { failCommit: false };
  const handler = createHandler({
    allowLegacyEnrollment: legacyEnrollment,
    getPhoneNumber,
    phoneSecret: 'offline-test-only-key-not-for-deployment',
    read: async () => { control.reads = (control.reads || 0) + 1; return structuredClone(doc); },
    commit: async (revision, payload) => {
      const gate = gated ? gates.shift() : null;
      if (gate) { gate.reached.resolve(); await gate.release.promise; }
      if (control.failCommit || doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload: legacyEnrollment ? admitFixtureMembers(payload) : payload };
      return true;
    },
    ...adapters,
  });
  const invoke = (event, context) => handler(event, context);
  const accountOf = (openId) => require('node:crypto').createHash('sha256').update(openId).digest('hex');
  // 真实客户端在每次建档动作里都带本轮确认的范围：harness 自动补上
  const scopeOf = (openId) => {
    const data = doc.payload ? JSON.parse(doc.payload) : null;
    return { id: WORKSPACE_ID, memberId: data ? data.members[accountOf(openId)] : 'admin', accountId: accountOf(openId) };
  };
  const withScope = (openId, action, args) => {
    if (action === 'saveSample' && !args[1] && args[3] && typeof args[3] === 'object' && !args[3].scope) {
      return [args[0], args[1], args[2], { ...args[3], scope: scopeOf(openId) }];
    }
    if (action === 'reviewCreate' && args[2] && typeof args[2] === 'object' && !args[2].scope) {
      return [args[0], args[1], { ...args[2], scope: scopeOf(openId) }];
    }
    if ((action === 'getCreateRequestResult' || action === 'sealCreateRequest') && args.length < 2) {
      return [args[0], scopeOf(openId)];
    }
    return args;
  };
  const raw = (openId, action, args, appId = APP_ID) => invoke({ action, args: withScope(openId, action, args || []), role: 'admin', OPENID: admin }, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' });
  async function run(openId, action, ...args) {
    const result = await raw(openId, action, args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  }
  // 直接改写已落库 payload，用于构造旧形状记录
  const patch = (mutate) => { const data = JSON.parse(doc.payload); mutate(data); doc = { ...doc, payload: JSON.stringify(data) }; };
  const gate = () => { const entry = { reached: defer(), release: defer() }; gates.push(entry); return entry; };
  return { raw, run, invoke, doc: () => doc, patch, gate, control };
}

// 编号规则要求 16-96 位字母数字与连字符，业务用例统一用这个前缀
const C = (name) => 'receive-202611230000-' + name;

// 合规客户端的建档：声明意图后提交，服务端要求核对候选时先核对再确认新建
async function create(h, openId, fields, requestId, intent = { intent: 'createNew' }) {
  const first = await h.raw(openId, 'saveSample', [fields, '', requestId, intent]);
  if (first.ok && first.data && first.data.status === 'needsReview') {
    return h.run(openId, 'saveSample', fields, '', requestId, { ...intent, review: first.data.reviewToken });
  }
  assert.equal(first.ok, true, first.message);
  return first.data;
}

async function seed(quantity = 5, requestId = 'create-receipt-0001') {
  const h = harness();
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, { ...fields, quantity }, requestId);
  await h.run(buyer, 'shipSample', sample.id);
  return { h, sample };
}

test('warehouse presentation mode defaults off and only administrators can change it for all members', async () => {
  const { h } = await seed();
  const readMode = async () => (await h.run(buyer, 'getSnapshot')).presentationMode;
  assert.equal(await readMode(), false);
  assert.equal((await h.raw(buyer, 'setPresentationMode', [true])).ok, false);
  assert.equal((await h.raw(admin, 'setPresentationMode', ['true'])).ok, false);
  assert.equal(await readMode(), false);
  await h.run(admin, 'setPresentationMode', true);
  await h.run(admin, 'setPresentationMode', true);
  assert.equal(await readMode(), true);
  assert.equal((await h.raw(buyer, 'setPresentationMode', [false])).ok, false);
  assert.equal(await readMode(), true);
  await h.run(admin, 'setPresentationMode', false);
  assert.equal(await readMode(), false);
});

test('cloud bootstrap, native identity, shared receipt and membership revocation', async () => {
  const h = harness();
  assert.equal((await h.raw(unknown, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await h.raw(admin, 'getSnapshot', [], 'wrong-app')).code, 'IDENTITY');
  assert.equal((await h.run(unknown, 'identity')), unknown);
  assert.equal((await h.run(admin, 'getSnapshot')).samples.length, 0);
  assert.equal(h.doc().bootstrapOpenId, undefined);
  assert.equal((await h.raw(unknown, 'reset')).code, 'ACTION');
  const member = await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  assert.equal(member.openId, undefined);
  const sample = await create(h, buyer, fields, 'create-cloud-test-01');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }];
  const before = h.doc().revision;
  assert.equal((await h.raw(buyer, 'receiveSamples', [entries, C('buyer-denied')])).code, 'REJECTED');
  assert.equal(h.doc().revision, before);
  const { payload } = await h.run(buyer, 'getOrCreateSampleQr', sample.id);
  assert.equal((await h.run(buyer, 'resolveCode', payload)).sampleId, sample.id);
  await h.run(admin, 'receiveSamples', entries, C('valid'));
  assert.equal((await h.run(buyer, 'getSample', sample.id)).sample.stockQuantity, 2);
  await h.run(admin, 'handoverUser', member.id, 'admin');
  assert.equal((await h.raw(buyer, 'getSample', [sample.id])).code, 'MEMBERSHIP');
  assert.equal((await h.raw(buyer, 'resolveCode', [payload])).code, 'MEMBERSHIP');
  await h.run(admin, 'saveSample', { description: '管理员补充说明' }, sample.id);
  const updated = await h.run(admin, 'getSample', sample.id);
  assert.equal(updated.sample.submitterId, member.id);
  assert.equal(updated.sample.ownerId, 'admin');
  assert.equal(updated.logs[0].actorId, 'admin');
});

test('deployment target keeps defaults, supports isolated overrides and is admin-only read-only', async () => {
  assert.deepEqual(configuredTarget({}), { functionName: 'sencheWarehouse', collection: 'senche_warehouse', document: 'main' });
  assert.deepEqual(configuredTarget({
    SENCHE_WAREHOUSE_FUNCTION: 'sencheWarehouseE2E',
    SENCHE_WAREHOUSE_COLLECTION: 'e2e_warehouse',
    SENCHE_WAREHOUSE_DOCUMENT: 'run-space',
  }), { functionName: 'sencheWarehouseE2E', collection: 'e2e_warehouse', document: 'run-space' });
  const h = harness();
  assert.deepEqual(await h.run(admin, 'getTarget'), { functionName: 'sencheWarehouse', envId: 'isolated-test-env', collection: 'senche_warehouse', document: 'main' });
  assert.equal(h.doc().revision, 0);
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(admin, 'getTarget'), { functionName: 'sencheWarehouse', envId: 'isolated-test-env', collection: 'senche_warehouse', document: 'main' });
  assert.equal((await h.raw(buyer, 'getTarget')).code, 'REJECTED');
  assert.equal((await h.raw(unknown, 'getTarget')).code, 'PHONE_REQUIRED');
  assert.equal(h.doc().revision, revision);
});

const release = { ...demoTarget, sourceSha: 'a'.repeat(40) };
const storage = 'cloud://' + release.envId + '.bucket/';
const demoContext = { OPENID: admin, APPID: APP_ID, ENV: release.envId };
const demoEvent = (action, args) => ({ action, args, sourceSha: release.sourceSha });

test('demo package refuses a wrong or missing runtime target before I/O', async () => {
  let runtime = { ...release };
  const options = {
    demoRelease: release, imageDirectory: release.imageDirectory, filePrefix: storage,
    target: (context) => ({ ...runtime, appId: context.APPID, envId: context.ENV }),
  };
  const h = harness(options);
  assert.deepEqual(await h.invoke(demoEvent('checkRelease'), { ...demoContext, OPENID: unknown }),
    { ok: true, data: release });
  for (const [field, value] of [['functionName', undefined], ['functionName', 'sencheWarehouse'],
    ['collection', 'senche_warehouse'], ['document', 'main'], ['imageDirectory', 'senche-warehouse/']]) {
    runtime = { ...release, [field]: value };
    assert.equal((await h.invoke(demoEvent('saveSample', [fields]), demoContext)).code, 'TARGET');
  }
  runtime = { ...release };
  assert.equal((await h.invoke(demoEvent('getSnapshot'), { ...demoContext, ENV: undefined })).code, 'TARGET');
  assert.equal((await h.invoke(demoEvent('getSnapshot'), { ...demoContext, APPID: 'wrong' })).code, 'IDENTITY');
  assert.equal((await h.invoke({ action: 'getSnapshot' }, demoContext)).code, 'TARGET');
  assert.equal(h.control.reads, undefined);
  for (const filePrefix of [undefined, 'cloud://wrong-env.bucket/', storage + 'some-path/']) {
    const invalid = harness({ ...options, filePrefix });
    assert.equal((await invalid.invoke(demoEvent('checkRelease'), demoContext)).code, 'TARGET');
    assert.equal(invalid.control.reads, undefined);
  }
});

test('warehouse keeps uploaded and previously stored image references inside the authorized directory', async () => {
  const requested = [];
  let uploadedPath;
  let returnedPrefix = storage;
  const h = harness({
    demoRelease: release, imageDirectory: release.imageDirectory, filePrefix: storage,
    target: () => release,
    async upload(path) { uploadedPath = path; return returnedPrefix + path; },
    async temporaryUrls(ids) { requested.push(...ids); return ids.map(() => 'https://example.test/image'); },
  });
  const invoke = (action, ...args) => h.invoke(demoEvent(action, args), demoContext);
  const jpg = Buffer.from([255, 216, 255]).toString('base64');
  const snapshot = await invoke('getSnapshot');
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.data.workspace.id, WORKSPACE_ID);
  const result = await invoke('uploadImage', jpg);
  assert.equal(result.ok, true);
  assert.match(uploadedPath, /^senche-demo\/20261123\/[0-9a-f]{64}\/[0-9a-f-]{36}\.jpg$/);
  returnedPrefix = 'cloud://other-env.bucket/';
  assert.equal((await invoke('uploadImage', jpg)).code, 'IMAGE');
  const good = result.data.fileId;
  const outside = good.replace(release.imageDirectory, 'senche-warehouse/');
  const created = await invoke('saveSample', { ...fields, images: [good] }, '', 'demo-create-with-image',
    { intent: 'createNew', scope: snapshot.data.workspace });
  assert.equal(created.ok, true, created.message);
  h.patch((data) => { data.state.samples[0].images = [outside, good]; });
  const detail = await invoke('getSample', created.data.id);
  assert.deepEqual(requested, [good]);
  assert.deepEqual(detail.data.sample.imageUrls, ['', 'https://example.test/image']);
  assert.equal((await invoke('saveSample', { ...fields, images: [outside, good] }, created.data.id)).code, 'REJECTED');
});

test('presentation detail checks sample scope before signing only explicitly tagged sample photos', async () => {
  const filePrefix = 'cloud://isolated-test-env.bucket/';
  const image = n => filePrefix + 'senche-warehouse/' + 'a'.repeat(64) + '/' + String(n).padStart(36, '0') + '.jpg';
  const batches = [];
  const h = harness({ filePrefix, async temporaryUrls(ids) {
    batches.push(ids);
    return ids.map((file) => 'https://example.test/' + file.slice(-5));
  } });
  await h.run(admin, 'addUser', { name: '外部买手', role: 'buyer', openId: buyer });
  const sample = await create(h, admin, { ...fields, brand: '品牌', sellingPoints: '卖点' }, 'presentation-card-0001');
  h.patch(({ state }) => Object.assign(state.samples[0], {
    images: [image(1), image(2), image(3)], imageKinds: ['物流面单', '样品实拍'],
  }));
  await h.run(admin, 'setPresentationMode', true);
  const option = { view: 'detailPage' };
  assert.equal(await h.run(buyer, 'getSample', sample.id, option), null);
  assert.deepEqual(batches, []);
  const card = await h.run(admin, 'getSample', sample.id, option);
  assert.deepEqual(card, { presentationMode: true, sample: {
    name: fields.name, code: sample.code, spec: fields.spec, brand: '品牌', category: fields.category,
    sellingPoints: '卖点', imageKinds: ['样品实拍'], imageUrls: ['https://example.test/2.jpg'],
  } });
  assert.deepEqual(batches, [[image(2)]]);
  assert.ok((await h.run(admin, 'getSample', sample.id)).detailScope);
  await h.run(admin, 'setPresentationMode', false);
  assert.ok((await h.run(admin, 'getSample', sample.id, option)).detailScope);
  assert.deepEqual(batches.slice(1), [[image(1), image(2), image(3)], [image(1), image(2), image(3)]]);
});

test('library signs only visible first images in bounded batches and preserves rows after a failed batch', async () => {
  const filePrefix = 'cloud://isolated-test-env.bucket/';
  const root = filePrefix + 'senche-warehouse/';
  const account = 'a'.repeat(64);
  const file = (index) => root + account + '/' + String(index).padStart(36, '0') + '.jpg';
  const batches = [];
  const h = harness({ filePrefix, async temporaryUrls(ids) {
    batches.push(ids);
    if (ids.length === 50) throw new Error('unavailable');
    return ids.map(() => 'https://example.test/valid');
  } });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'internalBuyer', openId: buyer });
  await create(h, admin, fields, 'thumbnail-sample-0001');
  h.patch(({ state }) => {
    const base = state.samples[0];
    const visible = Array.from({ length: 51 }, (_, i) => ({ ...base, id: 's' + i, images: [file(i), file(900)] }));
    state.samples = [...visible,
      { ...base, id: 'duplicate', images: [file(50)] },
      { ...base, id: 'outside', images: [file(100).replace('isolated-test-env', 'other-env')] },
      { ...base, id: 'traversal', images: [root + '../sensitive.png'] },
      { ...base, id: 'incoming', images: [root + 'incoming/' + account + '/photo.jpg'] },
      { ...base, id: 'archive', deleted: true, images: [file(200)] },
    ].map((row) => ({ ...row, code: row.id }));
  });
  await h.run(admin, 'getSnapshot');
  assert.equal((await h.raw(unknown, 'getSnapshot', [{ thumbnails: true }])).code, 'PHONE_REQUIRED');
  assert.equal(batches.length, 0);
  const options = { thumbnails: true, files: [file(777)] };
  const buyers = await h.run(buyer, 'getSnapshot', options);
  assert.deepEqual(batches, [Array.from({ length: 50 }, (_, i) => file(i)), [file(50)]]);
  assert.deepEqual(buyers.archivedSamples, []);
  assert.deepEqual(buyers.samples.filter((s) => s.thumbnailUrl).map((s) => s.id), ['s50', 'duplicate']);
  const wrongEnv = await h.invoke({ action: 'getSnapshot', args: [options] },
    { OPENID: buyer, APPID: APP_ID, ENV: 'other-env' });
  assert.equal(wrongEnv.ok, true);
  assert.equal(wrongEnv.data.samples.every((s) => s.thumbnailUrl === ''), true);
  assert.equal(batches.length, 2);
  const admins = await h.run(admin, 'getSnapshot', options);
  assert.deepEqual(batches[3], [file(50), file(200)]);
  assert.equal(admins.archivedSamples[0].thumbnailUrl, 'https://example.test/valid');
});

test('demo direct photos require a live grant and a sealed ID bound to the same member and submission', async (t) => {
  const objects = new Map();
  let downloads = 0;
  const h = harness({
    demoRelease: release, imageDirectory: release.imageDirectory, filePrefix: storage,
    target: () => release, env: { SENCHE_DIRECT_UPLOAD: '1' },
    async download(id) { downloads++; return objects.get(id); },
    async upload(path, bytes) { objects.set(storage + path, bytes); return storage + path; },
    async temporaryUrls(ids) { return ids.map((id) => objects.has(id) ? 'https://example.test/photo' : ''); },
  });
  const invoke = (OPENID, action, ...args) => h.invoke(demoEvent(action, args), { ...demoContext, OPENID });
  assert.equal((await invoke(admin, 'checkRelease')).data.directPhotoUpload, true);
  const { data: { workspace: scope } } = await invoke(admin, 'getSnapshot');
  assert.equal((await invoke(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer })).ok, true);
  const { data: { workspace: other } } = await invoke(buyer, 'getSnapshot');
  const id = 'create-direct-001';
  const otherId = 'create-direct-002';
  const grant = (await invoke(admin, 'reserveSamplePhoto', id, '', scope)).data;
  assert.equal((await invoke(unknown, 'reserveSamplePhoto', id, '', scope)).code, 'PHONE_REQUIRED');
  assert.equal((await invoke(buyer, 'finalizeSamplePhoto', id, '', scope, grant.fileId)).code, 'SCOPE');
  assert.equal((await invoke(buyer, 'finalizeSamplePhoto', id, '', other, grant.fileId)).code, 'IMAGE');
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', otherId, '', scope, grant.fileId)).code, 'IMAGE');
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', id, '', scope, grant.fileId.replace('.bucket/', '.other/'))).code, 'IMAGE');
  const clock = t.mock.method(Date, 'now', () => new Date('2099-01-01').getTime());
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', id, '', scope, grant.fileId)).code, 'IMAGE');
  clock.mock.restore();
  assert.equal(downloads, 0);
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', id, '', scope, grant.fileId)).code, 'IMAGE');
  const photo = Buffer.alloc(5_000_001);
  photo.set([255, 216, 255]);
  objects.set(grant.fileId, photo);
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', id, '', scope, grant.fileId)).code, 'IMAGE');
  objects.set(grant.fileId, photo.subarray(0, 5_000_000));
  const finalize = () => invoke(admin, 'finalizeSamplePhoto', id, '', scope, grant.fileId);
  const finalized = await finalize();
  assert.equal(finalized.ok, true, finalized.message);
  const fileId = finalized.data.fileId;
  assert.deepEqual(await finalize(), finalized);
  assert.equal(objects.get(fileId).length, 5_000_000);
  const createWith = (who, requestId, workspace, file) =>
    invoke(who, 'saveSample', { ...fields, images: [file] }, '', requestId, { intent: 'createNew', scope: workspace });
  assert.equal((await createWith(admin, id, scope, grant.fileId)).code, 'REJECTED');
  assert.equal((await createWith(admin, otherId, scope, fileId)).code, 'REJECTED');
  assert.equal((await createWith(buyer, id, other, fileId)).code, 'REJECTED');
  const saved = await createWith(admin, id, scope, fileId);
  assert.equal(saved.ok, true, saved.message);
  const revision = h.doc().revision;
  objects.delete(grant.fileId);
  const replay = await createWith(admin, id, scope, fileId);
  assert.equal(replay.data.id, saved.data.id);
  assert.equal(h.doc().revision, revision);
  const legacy = storage + release.imageDirectory + scope.accountId + '/12345678-1234-4567-8910-123456789abc.jpg';
  objects.set(legacy, Buffer.from([255, 216, 255]));
  h.patch((data) => { data.state.samples[0].images.push(legacy); });
  const detail = await invoke(admin, 'getSample', saved.data.id);
  assert.deepEqual(detail.data.sample.images, [fileId, legacy]);
  assert.deepEqual(detail.data.sample.imageUrls, ['https://example.test/photo', 'https://example.test/photo']);
  const library = await invoke(admin, 'getSnapshot', { thumbnails: true });
  assert.equal(library.data.samples.find((row) => row.id === saved.data.id).thumbnailUrl, 'https://example.test/photo');
  assert.equal((await invoke(admin, 'saveSample', { ...fields, images: [fileId, legacy] }, saved.data.id)).ok, true);
  const editId = 'edit-existing-photo-01';
  const editGrant = (await invoke(admin, 'reserveSamplePhoto', editId, saved.data.id, scope)).data;
  objects.set(editGrant.fileId, Buffer.from([255, 216, 255, 1]));
  assert.equal((await invoke(admin, 'finalizeSamplePhoto', editId, '', scope, editGrant.fileId)).code, 'IMAGE');
  const edit = await invoke(admin, 'finalizeSamplePhoto', editId, saved.data.id, scope, editGrant.fileId);
  assert.equal(edit.ok, true, edit.message);
  assert.equal((await createWith(admin, editId, scope, edit.data.fileId)).code, 'REJECTED');
  assert.equal((await invoke(admin, 'saveSample', { ...fields, images: [legacy, edit.data.fileId] }, saved.data.id, editId)).ok, true);
});

test('concurrent cloud writes retry without losing records and repeated creation is idempotent', async () => {
  const h = harness();
  await h.run(admin, 'getSnapshot');
  const results = await Promise.all([
    create(h, admin, fields, 'create-concurrent-a'),
    create(h, admin, { ...fields, name: '第二件' }, 'create-concurrent-b'),
  ]);
  assert.notEqual(results[0].id, results[1].id);
  const replay = await h.run(admin, 'saveSample', fields, '', 'create-concurrent-a', { intent: 'createNew' });
  assert.equal(replay.id, results[0].id);
  assert.equal((await h.run(admin, 'getSnapshot')).samples.length, 2);
  assert.equal((await h.raw(admin, 'saveSample', [{ ...fields, name: '修改输入' }, '', 'create-concurrent-a'])).code, 'CONFLICT');
});

// 空安全修正的必要条件：null/undefined 不抛、只透传白名单业务码、其余一律 REJECTED
test('only the whitelisted business code reaches the client', () => {
  assert.deepEqual(errorResult(Object.assign(new Error('操作编号已用于其他收货内容'), { code: 'RECEIPT_CONFLICT' })),
    { ok: false, code: 'RECEIPT_CONFLICT', message: '操作编号已用于其他收货内容' });
  assert.equal(errorResult(Object.assign(new Error('x'), { code: 'EPERM' })).code, 'REJECTED');
  assert.equal(errorResult(Object.assign(new Error('x'), { code: 'TCB_INVALID_PARAM' })).code, 'REJECTED');
  assert.deepEqual(errorResult(new TypeError('y')), { ok: false, code: 'REJECTED', message: '请求参数有误' });
  for (const thrown of [null, undefined, { code: undefined }, { code: null }, new Error('z'), 'text']) {
    const result = errorResult(thrown);
    assert.equal(result.ok, false);
    assert.equal(result.code, 'REJECTED');
    assert.equal(typeof result.message, 'string');
  }
});

test('receipt conflict surfaces through the real handler', async () => {
  const { h, sample } = await seed(5);
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 5, shelfId: 'shelf-a' }], C('conflict'));
  const conflict = await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 5, shelfId: 'shelf-a', note: '改备注' }], C('conflict')]);
  assert.equal(conflict.code, 'RECEIPT_CONFLICT');
  assert.equal((await h.run(admin, 'getSample', sample.id)).sample.receipts.length, 1);
});

test('operation metadata is stripped from every read outlet', async () => {
  const { h, sample } = await seed(2);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }];
  const first = await h.run(admin, 'receiveSamples', entries, C('strip'));
  const clean = (receipts, receipt) => {
    receipts.forEach((r) => { assert.ok(!('commandId' in r)); assert.ok(!('commandBy' in r)); });
    if (receipt) { assert.ok(!('commandId' in receipt)); assert.ok(!('commandBy' in receipt)); }
  };
  clean(first[0].receipts, first[0].receipt);
  const replay = await h.run(admin, 'receiveSamples', entries, C('strip'));
  assert.deepEqual(replay, first);
  const snapshot = await h.run(admin, 'getSnapshot');
  const listed = snapshot.samples.find((s) => s.id === sample.id);
  assert.deepEqual(listed.receipts, first[0].receipts);
  clean(listed.receipts, listed.receipt);
  const detail = await h.run(admin, 'getSample', sample.id);
  clean(detail.receipts, detail.sample.receipt);
  const check = await h.run(admin, 'receiptResult', C('strip'));
  assert.equal(check.status, 'found');
  assert.deepEqual(check.result, first);
  clean(check.result[0].receipts, check.result[0].receipt);
  await h.run(admin, 'deleteSample', sample.id);
  const archived = (await h.run(admin, 'getSnapshot')).archivedSamples.find((s) => s.id === sample.id);
  clean(archived.receipts, archived.receipt);
  // 反向断言：库里确实写了元数据，避免用例因「根本没写入」而假通过
  const stored = JSON.parse(h.doc().payload).state.receipts[0];
  assert.equal(stored.commandId, C('strip'));
  assert.equal(stored.commandBy, snapshot.user.id);
});

test('internal buyer view keeps the note blanking and drops the operation fields', async () => {
  const { h, sample } = await seed(2);
  await h.run(admin, 'addUser', { name: '另一买手', role: 'internalBuyer', openId: buyer2 });
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '外箱破损' }], C('buyer'));
  const other = (await h.run(buyer2, 'getSample', sample.id)).sample;
  assert.deepEqual(other.receipts, []);
  assert.equal(other.receipt.note, '');
  assert.ok(!('commandId' in other.receipt));
  assert.ok(!('commandBy' in other.receipt));
});

test('receiptResult is read-only and namespaced', async () => {
  const { h, sample } = await seed(3);
  await h.run(admin, 'addUser', { name: '管理员二', role: 'admin', openId: admin2 });
  const entries = [{ id: sample.id, quantity: 3, shelfId: 'shelf-a' }];
  const revision = h.doc().revision;
  assert.equal((await h.run(admin, 'receiptResult', C('namespace'))).status, 'absent');
  assert.equal(h.doc().revision, revision);
  await h.run(admin, 'receiveSamples', entries, C('namespace'));
  const written = h.doc().revision;
  assert.equal((await h.run(admin, 'receiptResult', C('namespace'))).status, 'found');
  assert.equal((await h.run(admin2, 'receiptResult', C('namespace'))).status, 'absent');
  assert.equal((await h.run(admin2, 'receiptResult', C('missing'))).status, 'absent');
  assert.equal(h.doc().revision, written);
  const buyerView = await h.raw(buyer, 'receiptResult', [C('namespace')]);
  assert.equal(buyerView.code, 'REJECTED');
});

test('validation failure, receipt conflict and revision conflict have distinct codes', async () => {
  const { h, sample } = await seed(4);
  assert.equal((await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 0, shelfId: 'shelf-a' }], C('invalid')])).code, 'REJECTED');
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 1, shelfId: 'shelf-a', note: '先收一件' }], C('codes'));
  assert.equal((await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '改数量' }], C('codes')])).code, 'RECEIPT_CONFLICT');
  h.control.failCommit = true;
  assert.equal((await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 3, shelfId: 'shelf-a' }], C('revision')])).code, 'CONFLICT');
});

test('receipt traces without a command record refuse any further write', async () => {
  const { h, sample } = await seed(4);
  const entries = [{ id: sample.id, quantity: 1, shelfId: 'shelf-a', note: '缺 3 件' }];
  await h.run(admin, 'receiveSamples', entries, C('orphan'));
  // 构造数据不一致：收货痕迹在、commands 原结果已丢，服务端无法再按编号定性
  h.patch((data) => { delete data.state.commands['admin:' + C('orphan')]; });
  const revision = h.doc().revision;
  const receipts = JSON.parse(h.doc().payload).state.receipts.length;
  assert.equal((await h.run(admin, 'receiptResult', C('orphan'))).status, 'inconsistent');
  const blocked = await h.raw(admin, 'receiveSamples', [entries, C('orphan')]);
  assert.equal(blocked.code, 'RECEIPT_CONFLICT');
  const after = JSON.parse(h.doc().payload);
  assert.equal(after.state.receipts.length, receipts);
  assert.equal(h.doc().revision, revision);
  // 状态既没被改写也没被补写，页面下次核实仍然得到同一个结论
  assert.equal((await h.run(admin, 'receiptResult', C('orphan'))).status, 'inconsistent');
});

test('same content in a different row order replays the original result', async () => {
  const h = harness();
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const a = await create(h, buyer, { ...fields, quantity: 2, trackingNo: 'ORDER-A' }, 'create-order-a-001');
  const b = await create(h, buyer, { ...fields, quantity: 3, trackingNo: 'ORDER-B' }, 'create-order-b-001');
  await h.run(buyer, 'shipSample', a.id);
  await h.run(buyer, 'shipSample', b.id);
  const first = await h.run(admin, 'receiveSamples', [{ id: a.id, quantity: 2, shelfId: 'shelf-a' }, { id: b.id, quantity: 3, shelfId: 'shelf-a' }], C('order'));
  const revision = h.doc().revision;
  const replay = await h.run(admin, 'receiveSamples', [{ id: b.id, quantity: 3, shelfId: 'shelf-a' }, { id: a.id, quantity: 2, shelfId: 'shelf-a' }], C('order'));
  assert.deepEqual(replay, first);
  assert.equal(JSON.parse(h.doc().payload).state.receipts.length, 2);
  assert.ok(h.doc().revision >= revision);
});

test('duplicate sample ids are rejected before any fingerprint comparison', async () => {
  const { h, sample } = await seed(5);
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '缺 3 件' }], C('dup'));
  const duplicate = await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }, { id: sample.id, quantity: 1, shelfId: 'shelf-a' }], C('dup')]);
  assert.equal(duplicate.code, 'REJECTED');
  assert.equal(duplicate.message, '请选择样品，不可重复');
  const revision = h.doc().revision;
  const clean = await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 1, shelfId: 'shelf-a' }, { id: sample.id, quantity: 1, shelfId: 'shelf-a' }], C('dup-fresh')]);
  assert.equal(clean.message, '请选择样品，不可重复');
  assert.equal(h.doc().revision, revision);
});

test('operation id with surrounding whitespace resolves to the same namespace', async () => {
  const { h, sample } = await seed(3);
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 1, shelfId: 'shelf-a', note: '先收一件' }], C('space'));
  const found = await h.run(admin, 'receiptResult', ' ' + C('space') + ' ');
  assert.equal(found.status, 'found');
  assert.equal(JSON.parse(h.doc().payload).state.receipts.length, 1);
});

test('legacy fingerprint replays with the old algorithm', async () => {
  const { h, sample } = await seed(2);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }];
  const first = await h.run(admin, 'receiveSamples', entries, C('legacy-anchor'));
  h.patch((data) => {
    const key = Object.keys(data.state.commands).find((k) => k.endsWith('legacy-anchor'));
    data.state.commands['admin:first'] = { fingerprint: JSON.stringify(entries), result: data.state.commands[key].result };
    delete data.state.commands[key];
  });
  const replay = await h.run(admin, 'receiveSamples', entries, 'first');
  assert.deepEqual(replay, first);
  const conflict = await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 1, shelfId: 'shelf-a', note: '改' }], 'first']);
  assert.equal(conflict.code, 'RECEIPT_CONFLICT');
});

test('short legacy id replays while new malformed id is rejected', async () => {
  const { h, sample } = await seed(4);
  const entries = [{ id: sample.id, quantity: 1, shelfId: 'shelf-a', note: '缺 3 件' }];
  assert.equal((await h.raw(admin, 'receiveSamples', [entries, 'short'])).message, '收货请求编号无效');
  const first = await h.run(admin, 'receiveSamples', entries, C('short-anchor'));
  h.patch((data) => {
    const key = Object.keys(data.state.commands).find((k) => k.endsWith('short-anchor'));
    data.state.commands['admin:short'] = { fingerprint: JSON.stringify(entries), result: data.state.commands[key].result };
    delete data.state.commands[key];
  });
  assert.deepEqual(await h.run(admin, 'receiveSamples', entries, 'short'), first);
});

test('absent is only a snapshot: the late in-flight write is still found afterwards', async () => {
  const h = harness({ gated: true });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, { ...fields, quantity: 5 }, 'create-late-0001');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '缺 3 件' }];
  const baseline = h.doc().revision;
  const gate = h.gate();
  const inFlight = h.raw(admin, 'receiveSamples', [entries, C('late')]);
  await gate.reached.promise;
  const absent = await h.run(admin, 'receiptResult', C('late'));
  assert.equal(absent.status, 'absent');
  assert.equal(h.doc().revision, baseline);
  gate.release.resolve();
  const landed = await inFlight;
  assert.equal(landed.ok, true);
  const found = await h.run(admin, 'receiptResult', C('late'));
  assert.equal(found.status, 'found');
  assert.deepEqual(found.result, landed.data);
  const receipts = JSON.parse(h.doc().payload).state.receipts.filter((r) => r.commandBy === 'admin' && r.commandId === C('late'));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].quantity, 2);
  assert.equal(h.doc().revision, baseline + 1);
});

test('same content retry after a late landing replays with one receipt', async () => {
  const h = harness({ gated: true });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, { ...fields, quantity: 5 }, 'create-late-0002');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '缺 3 件' }];
  const gate = h.gate();
  const inFlight = h.raw(admin, 'receiveSamples', [entries, C('late-retry')]);
  await gate.reached.promise;
  gate.release.resolve();
  const landed = await inFlight;
  const replay = await h.run(admin, 'receiveSamples', entries, C('late-retry'));
  assert.deepEqual(replay, landed.data);
  const state = JSON.parse(h.doc().payload).state;
  assert.equal(state.receipts.filter((r) => r.commandId === C('late-retry')).length, 1);
  assert.equal(state.units.length, 2);
});

test('edited retry after a late landing conflicts and reports the original as landed', async () => {
  const h = harness({ gated: true });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, { ...fields, quantity: 5 }, 'create-late-0003');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '缺 3 件' }];
  const gate = h.gate();
  const inFlight = h.raw(admin, 'receiveSamples', [entries, C('late-edit')]);
  await gate.reached.promise;
  gate.release.resolve();
  await inFlight;
  const landed = JSON.parse(h.doc().payload).state;
  const conflict = await h.raw(admin, 'receiveSamples', [[{ id: sample.id, quantity: 4, shelfId: 'shelf-a', note: '改数量' }], C('late-edit')]);
  assert.equal(conflict.code, 'RECEIPT_CONFLICT');
  const found = await h.run(admin, 'receiptResult', C('late-edit'));
  assert.equal(found.status, 'found');
  assert.equal(found.result[0].receipts[0].quantity, 2);
  const state = JSON.parse(h.doc().payload).state;
  assert.equal(state.receipts.filter((r) => r.commandId === C('late-edit')).length, 1);
  assert.equal(state.units.length, 2);
  // 冲突的那次修改一行都没写：收货、单件与异常都停在原提交落账后的样子
  assert.deepEqual(state.exceptions, landed.exceptions);
});

test('late original arriving after an edited retry is refused, not double written', async () => {
  const h = harness({ gated: true });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, { ...fields, quantity: 5 }, 'create-late-0004');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '缺 3 件' }];
  const gate = h.gate();
  const inFlight = h.raw(admin, 'receiveSamples', [entries, C('late-order')]);
  await gate.reached.promise;
  assert.equal((await h.run(admin, 'receiptResult', C('late-order'))).status, 'absent');
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 4, shelfId: 'shelf-a', note: '改数量' }], C('late-order'));
  gate.release.resolve();
  const late = await inFlight;
  assert.equal(late.code, 'RECEIPT_CONFLICT');
  const state = JSON.parse(h.doc().payload).state;
  const receipts = state.receipts.filter((r) => r.commandId === C('late-order'));
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].quantity, 4);
  assert.equal(state.units.length, 4);
});

test('pending legacy applications still support administrator approval and duty handover requires active phone admission', async () => {
  let phoneCalls = 0;
  const h = harness({ legacyEnrollment: false, getPhoneNumber: async () => {
    phoneCalls += 1;
    return { countryCode: '86', purePhoneNumber: '13800000000' };
  } });
  await h.run(admin, 'getSnapshot');
  assert.equal((await h.raw(admin, 'addUser', [{ name: 'old route', role: 'admin', openId: buyer }])).code, 'ACTION');
  assert.equal((await h.raw(buyer, 'loginPhone', ['unused-code'])).code, 'PHONE_NOT_ALLOWED');
  assert.equal(phoneCalls, 1);
  const invite = await h.run(admin, 'createInvite');
  assert.equal((await h.raw(buyer, 'applyMembership', [invite.token, '采购甲'])).code, 'PHONE_REQUIRED');
  await h.run(admin, 'revokeInvite', invite.id);
  const id = 'existing-application';
  h.patch(data => {
    const crypto = require('node:crypto');
    const identity = crypto.createHash('sha256').update(buyer).digest('hex');
    data.people.applications.push({ id, identity, name: '采购甲', status: 'pending', createdAt: '2026-11-24' });
    const key = crypto.createHmac('sha256', 'offline-test-only-key-not-for-deployment').update('+8613800000000').digest('hex');
    data.people.phoneAllowlist[key] = { active: true };
  });
  await h.run(admin, 'reviewMembership', id, 'approve', 'buyer');
  assert.equal((await h.raw(buyer, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.deepEqual(await h.run(buyer, 'loginPhone', 'valid-code'), { phoneVerified: true });
  assert.equal(phoneCalls, 2);
  const snapshot = await h.run(buyer, 'getSnapshot');
  assert.equal(snapshot.user.role, 'buyer');
  assert.equal((await h.raw(buyer, 'getMembershipAdmin', [])).code, 'REJECTED');
  assert.ok(!h.doc().payload.includes('13800000000'));
  assert.ok(!h.doc().payload.includes(invite.token));
  const shipment = await create(h, buyer, fields, 'create-admission-test-1');
  const exception = await h.run(buyer, 'openException', shipment.id, { kind: 'other', note: '核对' });
  await h.run(admin, 'setMemberActive', snapshot.user.id, false);
  assert.deepEqual((await h.run(admin, 'getMembershipAdmin')).duties.map(x => x.id), [shipment.id, exception.id]);
  assert.equal((await h.raw(buyer, 'getSample', [shipment.id])).code, 'MEMBERSHIP');
  await h.run(admin, 'setMemberActive', snapshot.user.id, true, 'buyer');
  assert.equal((await h.raw(buyer, 'shipSample', [shipment.id])).code, 'REJECTED');
  assert.equal((await h.raw(buyer, 'addExceptionNote', [exception.id, '未经指派'])).code, 'REJECTED');
  await h.run(admin, 'assignMemberDuty', 'sample', shipment.id, 'admin');
  await h.run(admin, 'assignMemberDuty', 'exception', exception.id, 'admin');
  const reassigned = (await h.run(admin, 'getSample', shipment.id)).sample;
  assert.equal(reassigned.ownerId, 'admin');
  assert.equal(reassigned.submitterId, snapshot.user.id);
});

test('an assigned internal buyer ships without editing the original submission and external buyers cannot take unclaimed parcels', async () => {
  const h = harness();
  const submitting = await h.run(admin, 'addUser', { name: '提交人', role: 'buyer', openId: buyer });
  const receiver = await h.run(admin, 'addUser', { name: '交接人', role: 'internalBuyer', openId: buyer2 });
  const foreign = await create(h, buyer, fields, 'create-handover-0001');
  const exception = { carrier: '顺丰速运', trackingNo: 'unclaimed-test', note: '待核对', assigneeId: submitting.id };
  assert.equal((await h.raw(admin, 'openUnclaimedParcel', [exception])).code, 'REJECTED');
  const accepted = await h.run(admin, 'openUnclaimedParcel', { ...exception, assigneeId: receiver.id });
  await h.run(buyer2, 'addExceptionNote', accepted.exception.id, '受理');
  const peer = (await h.run(buyer2, 'getSample', foreign.id)).sample;
  assert.equal(peer.canShip, false);
  assert.equal((await h.raw(buyer2, 'shipSample', [foreign.id])).code, 'REJECTED');
  await h.run(admin, 'setMemberActive', submitting.id, false);
  await h.run(admin, 'assignMemberDuty', 'sample', foreign.id, receiver.id);
  const snapshot = await h.run(buyer2, 'getSnapshot');
  assert.equal(snapshot.demoPersonas, undefined);
  assert.deepEqual(snapshot.users.map(member => member.id), [receiver.id]);
  assert.ok(snapshot.tasks.some(task => task.sampleId === foreign.id && task.assigneeId === receiver.id));
  const sample = (await h.run(buyer2, 'getSample', foreign.id)).sample;
  assert.equal(sample.canShip, true);
  assert.equal(sample.canEdit, false);
  assert.equal(sample.trackingNo, fields.trackingNo);
  assert.equal((await h.raw(buyer2, 'saveSample', [{ name: '普通改名' }, foreign.id])).code, 'REJECTED');
  assert.equal((await h.run(buyer2, 'shipSample', foreign.id)).status, 'transit');
});

test('late arrivals preserve original close, quarantine excess, and correct only the selected physical unit', async () => {
  const { h, sample } = await seed();
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 4, shelfId: 'shelf-a', note: '少一件' }], C('short-close'));
  const initial = await h.run(admin, 'getSample', sample.id);
  await h.run(admin, 'resolveException', initial.exceptions[0].id, { resolution: '先按四件结案', shortClose: true });
  const original = (await h.run(admin, 'getSample', sample.id)).sample.shortCloseSnapshot;
  const first = { evidenceRef: 'LATE-A', quantity: 1 };
  assert.equal((await h.raw(buyer, 'receiveLateArrival', [sample.id, first])).code, 'REJECTED');
  const arrived = await h.run(admin, 'receiveLateArrival', sample.id, first, C('late-a'));
  assert.equal(arrived.operationId, C('late-a'));
  const beforeRetry = h.doc().revision;
  assert.deepEqual(await h.run(admin, 'receiveLateArrival', sample.id, first, C('late-a')), arrived);
  assert.equal(h.doc().revision, beforeRetry);
  await h.run(admin, 'receiveLateArrival', sample.id, { evidenceRef: 'LATE-B', carrier: '顺丰速运', trackingNo: 'SUPPLEMENT', quantity: 1 });
  const subsequent = await h.run(admin, 'getSample', sample.id);
  const replacement = subsequent.units.find(unit => unit.arrivalKind === 'replacement');
  const excess = subsequent.units.find(unit => unit.arrivalKind === 'excess');
  assert.ok(replacement.code.endsWith('-00005'));
  assert.ok(excess.code.endsWith('-00006'));
  assert.equal((await h.raw(admin, 'shelveLateUnit', [sample.id, excess.id, 'shelf-a'])).code, 'REJECTED');
  assert.equal((await h.raw(admin, 'disposeUnits', [sample.id, [excess.id], 'returned', '多到', '商家'])).code, 'REJECTED');
  await h.run(admin, 'disposeUnits', sample.id, [subsequent.units[0].id], 'consumed', '取样', '');
  await h.run(admin, 'shelveLateUnit', sample.id, replacement.id, 'shelf-a');
  const { sample: after } = await h.run(admin, 'getSample', sample.id);
  assert.deepEqual(after.arrivalSummary, { declaredQty: 5, actualArrivalQty: 6, closedShortageQty: 1,
    unfilledQty: 0, excessPendingQty: 1, availableQty: 4 });
  await h.run(admin, 'correctLateUnit', sample.id, replacement.id, 'stored', '误录');
  const corrected = await h.run(admin, 'getSample', sample.id);
  assert.deepEqual(corrected.sample.shortCloseSnapshot, original);
  assert.equal(corrected.sample.remainingQuantity, 0);
  assert.equal(corrected.sample.arrivalSummary.actualArrivalQty, 5);
  assert.equal(corrected.sample.arrivalSummary.unfilledQty, 1);
  assert.equal(corrected.units.find(unit => unit.id === replacement.id).status, 'voided');
  assert.equal(corrected.units.find(unit => unit.id === excess.id).status, 'quarantined');
});

test('repeating the same detail operation is read-only and a changed request cannot reuse its receipt', async () => {
  const { h, sample } = await seed();
  const fields = { kind: 'other', note: '现场核对' };
  const args = [sample.id, fields, 'detail-exception-0001'];
  const result = await h.run(buyer, 'openException', ...args);
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'openException', ...args), result);
  assert.equal(h.doc().revision, revision);
  assert.equal((await h.raw(buyer, 'openException', [sample.id, { ...fields, note: '另一条' }, args[2]])).code, 'CONFLICT');
  assert.equal((await h.run(admin, 'getSample', sample.id)).exceptions.length, 1);
});

// CDPF-25 样品二维码：码面只有不透明令牌，映射留在服务端文档顶层，与 state 并列
const QR_PAYLOAD = /^SENCHE:SQ1:[0-9a-f]{32}$/;
const QR_PREFIX = 'SENCHE:SQ1:';

async function qrWorld(options) {
  const h = harness(options);
  await h.run(admin, 'getSnapshot');
  const member = await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const sample = await create(h, buyer, fields, 'create-sample-qr-01');
  return { h, member, sample };
}

test('a saved sample is issued its own opaque code that no ordinary response carries', async () => {
  const { h, sample } = await qrWorld();
  const second = await create(h, buyer, { ...fields, trackingNo: 'QR-SECOND' }, 'create-sample-qr-02');
  const first = await h.run(buyer, 'getOrCreateSampleQr', sample.id);
  const other = await h.run(buyer, 'getOrCreateSampleQr', second.id);
  assert.match(first.payload, QR_PAYLOAD);
  assert.match(other.payload, QR_PAYLOAD);
  assert.notEqual(first.payload, other.payload);
  // 建档那次提交已经发码：详情弹层第一次取码不写库
  assert.equal(first.created, false);
  const settled = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'getOrCreateSampleQr', sample.id), first);
  assert.equal(h.doc().revision, settled);
  // 令牌只留在服务端：快照、详情回包和建档回执都不带
  const token = first.payload.slice(QR_PREFIX.length);
  assert.equal(JSON.parse(h.doc().payload).sampleQrTokens[sample.id], token);
  const snapshot = await h.run(buyer, 'getSnapshot');
  const detail = await h.run(buyer, 'getSample', sample.id);
  assert.equal(JSON.stringify([snapshot, detail]).includes(token), false);
});

test('a historical sample is backfilled once and the mapping is never rewritten', async () => {
  const { h, sample } = await qrWorld();
  // 历史文档：没有顶层映射
  h.patch((data) => { delete data.sampleQrTokens; });
  const before = h.doc().revision;
  const minted = await h.run(buyer, 'getOrCreateSampleQr', sample.id);
  assert.match(minted.payload, QR_PAYLOAD);
  assert.equal(minted.created, true);
  assert.equal(h.doc().revision, before + 1);
  const settled = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'getOrCreateSampleQr', sample.id), { payload: minted.payload, created: false });
  assert.equal(h.doc().revision, settled);
  assert.deepEqual(Object.keys(JSON.parse(h.doc().payload).sampleQrTokens), [sample.id]);
  // 幂等的补充不会碰到业务记录
  assert.equal((await h.run(admin, 'getSnapshot')).samples.length, 1);
});

test('two devices opening the same historical code keep exactly one mapping', async () => {
  const { h, sample } = await qrWorld({ gated: true });
  h.patch((data) => { delete data.sampleQrTokens; });
  const before = h.doc().revision;
  const entry = h.gate();
  const first = h.raw(buyer, 'getOrCreateSampleQr', [sample.id]);
  await entry.reached.promise;
  // 第二台设备在第一次提交落地前也判定缺码，它的 CAS 必然失败，只能重读已提交的赢家值
  const second = h.raw(buyer, 'getOrCreateSampleQr', [sample.id]);
  entry.release.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.ok, true, a.message);
  assert.equal(b.ok, true, b.message);
  assert.equal(a.data.payload, b.data.payload);
  assert.match(a.data.payload, QR_PAYLOAD);
  assert.equal(h.doc().revision, before + 1);
  assert.deepEqual(Object.keys(JSON.parse(h.doc().payload).sampleQrTokens), [sample.id]);
});

test('shipping and receipt change the status, never the code', async () => {
  const { h, sample } = await qrWorld();
  const code = (await h.run(buyer, 'getOrCreateSampleQr', sample.id)).payload;
  assert.deepEqual(await h.run(buyer, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
  await h.run(buyer, 'shipSample', sample.id);
  assert.deepEqual(await h.run(admin, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }], C('qr-receive'));
  const latest = (await h.run(admin, 'getSample', sample.id)).sample;
  assert.equal(latest.status, 'stored');
  assert.deepEqual(await h.run(admin, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
  assert.deepEqual(await h.run(buyer, 'getOrCreateSampleQr', sample.id), { payload: code, created: false });
  // 解析只读：不写库、不涨 revision、不写扫码日志
  const settled = h.doc().revision;
  await h.run(buyer, 'resolveCode', code);
  assert.equal(h.doc().revision, settled);
  assert.equal(JSON.parse(h.doc().payload).state.logs.some((row) => row.action === '扫码查询'), false);
});

test('a damaged, unknown or unsupported code resolves to nothing instead of a legacy lookup', async () => {
  const { h, sample } = await qrWorld();
  const code = (await h.run(buyer, 'getOrCreateSampleQr', sample.id)).payload;
  const token = code.slice(QR_PREFIX.length);
  const bad = [
    'SENCHE:SQ1:' + 'f'.repeat(32),          // 格式正确但不是本仓令牌
    'SENCHE:SQ1:' + token.slice(0, 31),      // 位数不足
    'SENCHE:SQ1:' + token + '0',             // 位数过多
    'SENCHE:SQ1:' + token.toUpperCase(),     // 令牌只认小写
    'SENCHE:SQ2:' + token,                   // 不支持的版本
    'SENCHE:SQ1:',                           // 只有前缀
    'SENCHE:SQ:' + token,                    // 缺版本号
  ];
  const settled = h.doc().revision;
  for (const payload of bad) {
    const result = await h.run(buyer, 'resolveCode', payload);
    assert.equal(result, null, payload);
  }
  assert.equal(h.doc().revision, settled);
  // 旧编号入口不受影响
  assert.deepEqual(await h.run(buyer, 'resolveCode', 'SENCHE:SAMPLE:' + sample.id), { kind: 'sample', sampleId: sample.id });
  assert.deepEqual(await h.run(buyer, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
});

test('an archived code opens for an administrator and gives a buyer nothing', async () => {
  const { h, sample } = await qrWorld();
  const code = (await h.run(buyer, 'getOrCreateSampleQr', sample.id)).payload;
  await h.run(buyer, 'deleteSample', sample.id);
  assert.equal(await h.run(buyer, 'resolveCode', code), null);
  assert.equal((await h.raw(buyer, 'getOrCreateSampleQr', [sample.id])).code, 'REJECTED');
  assert.deepEqual(await h.run(admin, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
  assert.deepEqual(await h.run(admin, 'getOrCreateSampleQr', sample.id), { payload: code, created: false });
});

test('a removed or disabled member gets nothing back from either code endpoint', async () => {
  const { h, member, sample } = await qrWorld();
  const code = (await h.run(buyer, 'getOrCreateSampleQr', sample.id)).payload;
  assert.equal((await h.raw(unknown, 'resolveCode', [code])).code, 'PHONE_REQUIRED');
  assert.equal((await h.raw(unknown, 'getOrCreateSampleQr', [sample.id])).code, 'PHONE_REQUIRED');
  await h.run(admin, 'handoverUser', member.id, 'admin');
  assert.equal((await h.raw(buyer, 'resolveCode', [code])).code, 'MEMBERSHIP');
  assert.equal((await h.raw(buyer, 'getOrCreateSampleQr', [sample.id])).code, 'MEMBERSHIP');
  assert.equal((await h.raw(buyer, 'getSample', [sample.id])).code, 'MEMBERSHIP');
  // 管理员仍能按码打开
  assert.deepEqual(await h.run(admin, 'resolveCode', code), { kind: 'sample', sampleId: sample.id });
});

test('an issuing request names a real sample id', async () => {
  const { h } = await qrWorld();
  assert.equal((await h.raw(buyer, 'getOrCreateSampleQr', ['../etc'])).code, 'ACTION');
  assert.equal((await h.raw(buyer, 'getOrCreateSampleQr', ['sample-missing'])).code, 'REJECTED');
});

test('admin numbering settings apply to future records, keep existing labels and reject stale changes', async () => {
  const { h, sample: original } = await seed(2);
  const oldDetails = (await h.run(admin, 'getSample', original.id)).sample;
  assert.match(oldDetails.code, /^SY-/);
  assert.match(oldDetails.typeCode, /^YP-/);
  assert.deepEqual((await h.run(admin, 'getSnapshot')).numberPrefixes, { sample: 'SY', type: 'YP' });
  assert.equal((await h.raw(buyer, 'setNumberPrefix', ['sample', 'SY', 'GH'])).ok, false);
  assert.equal((await h.raw(admin, 'setNumberPrefix', ['type', 'YP', 'bad/prefix'])).ok, false);
  await h.run(admin, 'setNumberPrefix', 'sample', 'SY', 'GH');
  await h.run(admin, 'setNumberPrefix', 'type', 'YP', 'SKU');
  assert.equal((await h.raw(admin, 'setNumberPrefix', ['sample', 'SY', 'ZZ'])).ok, false);
  await h.run(admin, 'setNumberPrefix', 'sample', 'SY', 'GH');
  const next = await create(h, buyer, { ...fields, name: '新规格示例' }, 'create-numbered-0001');
  assert.match(next.code, /^GH-[0-9]+$/);
  assert.match(next.typeCode, /^SKU-[0-9]{6}-[0-9]+$/);
  const replay = await create(h, buyer, { ...fields, name: '新规格示例' }, 'create-numbered-0001');
  assert.equal(replay.id, next.id);
  assert.equal((await h.run(admin, 'getSample', replay.id)).sample.code, next.code);
  const reused = await create(h, buyer, { ...fields, typeId: oldDetails.typeId }, 'create-existing-001', { intent: 'useExisting' });
  assert.match(reused.code, /^GH-/);
  assert.equal(reused.typeCode, oldDetails.typeCode);
  await h.run(admin, 'receiveSamples', [{ id: original.id, quantity: 2, shelfId: 'shelf-a' }], C('prefix'));
  const retained = (await h.run(admin, 'getSample', original.id)).sample;
  assert.equal(retained.code, oldDetails.code);
  assert.equal(retained.typeCode, oldDetails.typeCode);
  assert.ok(retained.units.every(unit => unit.code.startsWith(oldDetails.typeCode + '-')));
  assert.equal((await h.run(buyer, 'resolveCode', retained.units[0].code)).sampleId, original.id);
  const changes = (await h.run(admin, 'getSnapshot')).logs.filter(event => event.action === '修改编号规则');
  assert.equal(changes.length, 2);
  assert.deepEqual(changes.find(event => event.objectId === 'number-sample').changes,
    [{ field: '寄样编号前缀', before: 'SY', after: 'GH' }]);
});

test('an information sheet is bound to its creator and target, opens only after a fresh visibility check', async () => {
  const prefix = 'cloud://isolated-test-env.bucket/';
  const h = harness({ filePrefix: prefix, upload: async (path) => prefix + path,
    temporaryUrls: async (ids, maxAge) => { assert.equal(maxAge, 60); return ids.map(() => 'https://test.invalid/preview'); } });
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  const snap = await h.run(buyer, 'getSnapshot');
  const request = 'sheet-create-20261125';
  const contents = Buffer.from('%PDF-1.7\n').toString('base64');
  assert.equal((await h.raw(unknown, 'uploadSampleSheet', ['A.pdf', contents, request, '', snap.workspace])).ok, false);
  assert.equal((await h.raw(buyer, 'uploadSampleSheet', ['文件.xlsx', contents, request, '', snap.workspace])).ok, false);
  const oversized = Buffer.alloc(524289);
  oversized.write('%PDF-');
  assert.equal((await h.raw(buyer, 'uploadSampleSheet', ['过大.pdf', oversized.toString('base64'), request, '', snap.workspace])).ok, false);
  const grant = await h.run(buyer, 'uploadSampleSheet', '商品规格.pdf', contents, request, '', snap.workspace);
  const change = { op: 'replace', ...grant, visibility: 'admin' };
  const payload = { ...fields, sheetChange: change };
  const other = await h.raw(buyer, 'saveSample', [payload, '', request + 'x', { intent: 'createNew' }]);
  assert.equal(other.ok, false);
  assert.equal((await h.raw(buyer, 'reviewCreate', [payload, request + 'x', { intent: 'createNew' }])).ok, false);
  const created = await create(h, buyer, payload, request);
  assert.equal((await h.raw(buyer, 'uploadSampleSheet', ['迟到.pdf', contents, request, '', snap.workspace])).code, 'CONFLICT');
  assert.equal((await h.run(buyer, 'getSample', created.id)).sample.sheet, undefined);
  assert.equal((await h.raw(buyer, 'getSampleSheet', [created.id])).ok, false);
  assert.equal((await h.raw(admin, 'getSampleSheet', [created.id])).ok, false);
  h.patch(data => { data.state.users.find(u => u.id === 'admin').sensitiveView = true; });
  await h.run(admin, 'setSensitiveLock', true, false);
  const masked = await h.run(admin, 'getSample', created.id);
  assert.equal(masked.sample.sheet, undefined);
  assert.ok(masked.logs.every(row => !row.changes?.some(change => change.field === '商品信息表')));
  assert.equal((await h.raw(admin, 'getSampleSheet', [created.id])).ok, false);
  assert.equal((await h.raw(admin, 'saveSample', [{sheetChange:{op:'visibility',visibility:'public'}},created.id])).ok,false);
  await h.run(admin, 'setSensitiveLock', false, true);
  const stored = (await h.run(admin, 'getSample', created.id)).sample.sheet;
  assert.deepEqual(stored, { name: '商品规格.pdf', visibility: 'admin' });
  assert.equal((await h.run(admin, 'getSampleSheet', created.id)).url, 'https://test.invalid/preview');
  assert.equal((await h.raw(buyer, 'saveSample', [{sheetChange:{op:'visibility',visibility:'public'}},created.id])).ok,false);
  await h.run(admin, 'saveSample', { sheetChange: { op: 'visibility', visibility: 'public' } }, created.id);
  const detail = await h.run(admin, 'getSample', created.id);
  const changes = detail.logs.flatMap(row => row.changes || []).filter(row => row.field === '商品信息表');
  assert.deepEqual(changes.map(row => [row.before,row.after]), [['保密原件','公开规格表'],['','保密原件']]);
  assert.equal(JSON.stringify(changes).includes(grant.fileId), false);
  assert.equal(JSON.stringify(changes).includes(grant.name), false);
  const buyerDetails = await h.run(buyer, 'getSample', created.id);
  assert.equal(buyerDetails.logs.some(row => row.changes?.some(change => change.field === '商品信息表')), false);
  const replacement = await h.run(admin, 'uploadSampleSheet', '新规格.pdf', contents, request, created.id, (await h.run(admin, 'getSnapshot')).workspace);
  await h.run(admin, 'saveSample', { sheetChange: { op:'replace', ...replacement, visibility:'public' } }, created.id);
  const revised = (await h.run(buyer, 'getSample', created.id)).logs.find(row => row.changes?.some(change => change.field === '商品信息表'));
  assert.deepEqual(revised.changes, [{field:'商品信息表', before:'公开规格表', after:'已替换 · 公开规格表'}]);

  assert.equal((await h.run(buyer, 'getSampleSheet', created.id)).url, 'https://test.invalid/preview');
  h.patch(data => { data.state.users.find(u => u.id === snap.user.id).active = false; });
  assert.equal((await h.raw(buyer, 'getSampleSheet', [created.id])).ok, false);
  await h.run(admin, 'saveSample', { sheetChange: { op: 'remove' } }, created.id);
  assert.equal((await h.raw(admin, 'getSampleSheet', [created.id])).ok, false);
});

test('a camera result has an independent idempotent audit command; resolving the sample token stays read only', async () => {
  const {h,sample,member} = await qrWorld();
  const {payload} = await h.run(buyer,'getOrCreateSampleQr',sample.id);
  const before = h.doc().revision;
  const resolved = await h.run(buyer,'resolveCode',payload);
  assert.equal(h.doc().revision,before);
  const args = [resolved.kind,resolved.sampleId,member.id,'scan-20261125-000001'];
  await Promise.all([h.run(buyer,'recordCameraScan',...args), h.run(buyer,'recordCameraScan',...args)]);
  const audit = (await h.run(admin,'getSnapshot')).logs.filter((x) => x.detail === '相机识别');
  assert.equal(audit.length,1);
  assert.equal(audit[0].actorId,member.id);
  assert.equal(audit[0].sampleCode,sample.code);
  assert.ok(!JSON.stringify(audit).includes(payload));
  assert.equal((await h.raw(unknown,'recordCameraScan',args)).code,'PHONE_REQUIRED');
});

test('export endpoints honor server identity and warehouse revision and never grant or audit in the main record', async () => {
  const { createRequire } = require('node:module');
  const tool = createRequire(require('node:path').resolve('tools/package.json'));
  const service = require('../cloudfunctions/sencheWarehouse/export/index.ts');
  const records = new Map();
  const h = harness({
    exportService: { filterOptions: service.filterOptions, run: (input) => service.run({ ...input, excel: tool('exceljs/dist/exceljs.min.js'), engine: tool('re2js').RE2JS }) },
    exportJournal: {
      read: async key => records.get(key) || null,
      insert: async (key, row) => { records.set(key,row); return row; },
    }
  });
  const query = { scope: 'all' };
  assert.equal((await h.raw(admin, 'previewSampleExport', [query])).code, 'EXPORT_ACCESS');
  assert.equal(h.doc().revision, 0);
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '主管', role: 'admin', openId: admin2 });
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer, sampleExport: true });
  const second = (await h.run(admin2,'getSnapshot')).user;
  assert.equal((await h.raw(admin2,'previewSampleExport',[query])).code,'EXPORT_ACCESS');
  assert.equal((await h.raw(buyer,'previewSampleExport',[query])).code,'EXPORT_ACCESS');
  assert.equal((await h.raw(unknown,'previewSampleExport',[query])).code,'PHONE_REQUIRED');
  assert.equal((await h.run(admin2,'getSnapshot',{exportOptions:true})).exportFilterOptions,undefined);
  h.patch(data=>{data.state.users.find(u=>u.id===second.id).sampleExport=true;});
  const choices = (await h.run(admin2,'getSnapshot',{exportOptions:true})).exportFilterOptions;
  assert.ok(choices.owners.some(u=>u.id===second.id && u.name===second.name));
  const sample = await create(h,admin,fields,'create-test-export-001');
  const before = h.doc().revision;
  const preview = await h.run(admin2,'previewSampleExport',query);
  assert.deepEqual(preview.preview.map(row=>row.code),[sample.code]);
  assert.equal((await h.run(admin2,'exportSamplesXlsx',query,preview.previewToken,'export-handler-test-001')).count,1);
  assert.equal(h.doc().revision,before);assert.equal(records.size,1);
  assert.doesNotMatch(h.doc().payload,/export-handler-test-001/);
  await h.run(admin, 'shipSample', sample.id);
  assert.equal((await h.raw(admin2,'exportSamplesXlsx',[query,preview.previewToken,'export-handler-test-001'])).code,'EXPORT_STALE');
  await h.run(admin,'setMemberActive',second.id,false);
  assert.equal((await h.raw(admin2,'previewSampleExport',[query])).code,'MEMBERSHIP');
  await h.run(admin,'setMemberActive',second.id,true,'admin');
  assert.equal((await h.raw(admin2,'previewSampleExport',[query])).code,'EXPORT_ACCESS');
});

test('categories use stable IDs across hierarchy changes, guard in-use nodes and preserve historical names', async () => {
  const { h, sample } = await seed();
  // Old deployed rows used paths only. First mutation must recover their identities before a rename.
  h.patch(payload => {
    delete payload.state.categoryNodes;
    for (const item of [...payload.state.samples, ...payload.state.types]) delete item.categoryId;
  });
  const initial = await h.run(admin, 'getSnapshot');
  const root = initial.categoryNodes.find(node => node.name === '家居生活');
  const leaf = initial.categoryNodes.find(node => node.name === '杯壶器皿');
  const write = command => h.run(admin, 'maintainCategory', command);
  const denied = command => h.raw(admin, 'maintainCategory', [command]);
  const rename = { operation: 'rename', id: root.id, previousName: root.name, name: ' 家居 ' };
  assert.equal((await h.raw(buyer, 'maintainCategory', [rename])).ok, false);
  await write(rename);
  let saved = (await h.run(admin, 'getSample', sample.id)).sample;
  assert.deepEqual(saved.category, ['家居', '杯壶器皿']);
  assert.equal(saved.categoryId, leaf.id);
  assert.equal((await denied(rename)).ok, false);
  assert.equal((await denied({ operation: 'remove', id: leaf.id, previousName: leaf.name })).ok, false);
  assert.equal((await denied({ operation: 'remove', id: root.id, previousName: '家居' })).ok, false);
  const child = await write({ operation: 'add', parentId: leaf.id, name: '陶瓷' });
  const fourth = await write({ operation: 'add', parentId: child.id, name: '手绘' });
  assert.equal((await denied({ operation: 'add', parentId: child.id, name: ' 手绘 ' })).ok, false);
  const nodePath = ['家居', '杯壶器皿', '陶瓷', '手绘'];
  const newRow = await create(h, buyer, { ...fields, name: '手绘杯', category: nodePath, categoryId: fourth.id }, 'create-category-000123');
  assert.deepEqual((await h.run(buyer, 'getSample', newRow.id)).sample.category, nodePath);
  await h.run(admin, 'deleteSample', newRow.id);
  await write({ operation: 'remove', id: fourth.id, previousName: '手绘' });
  const replacement = await write({ operation: 'add', parentId: child.id, name: '手绘' });
  assert.notEqual(replacement.id, fourth.id);
  const stale = await h.raw(buyer, 'saveSample', [{ ...fields, categoryId: fourth.id, category: nodePath }, '', 'create-category-000124', { intent: 'createNew' }]);
  assert.equal(stale.ok, false);
  await write({ operation: 'rename', id: child.id, previousName: '陶瓷', name: '瓷器' });
  const historical = (await h.run(admin, 'getSample', newRow.id)).sample;
  assert.deepEqual(historical.category, nodePath);
  const audit = (await h.run(admin, 'getSnapshot')).logs.find(log => log.objectId === child.id && log.action === '重命名分类');
  assert.equal(audit.actorId, initial.user.id);
  assert.deepEqual(audit.changes, [{ field: '分类路径', before: '家居 / 杯壶器皿 / 陶瓷', after: '家居 / 杯壶器皿 / 瓷器' }]);
});

test('pausing sensitive viewing masks existing grants, never grants buyers, and restored members need a fresh entitlement', async () => {
  const { h, sample } = await seed();
  await h.run(admin, 'addUser', { name:'管理员二', role:'admin', openId:admin2 });
  const owner = (await h.run(buyer, 'getSnapshot')).user.id;
  const secondaryId = (await h.run(admin2, 'getSnapshot')).user.id;
  h.patch(data => {
    data.state.samples.find(item => item.id === sample.id).cost = '175.11';
    data.state.users.find(user => user.id === 'admin').sensitiveView = true;
    // Historical flags on a buyer must never satisfy the administrator requirement.
    data.state.users.find(user => user.id === owner).sensitiveView = true;
  });
  const get = who => h.run(who, 'getSample', sample.id);
  assert.equal((await get(admin)).sample.cost, '175.11');
  assert.equal((await get(buyer)).sample.cost, undefined);
  assert.equal((await get(buyer)).user.sensitiveView, false);
  assert.equal((await h.raw(buyer, 'setSensitiveLock', [true,false])).ok, false);
  const privatePayload = { ...fields, name:'保密入库', cost:'86.45', contact:'保密联系人' };
  const id = 'private-original-202611';
  const created = await create(h, admin, privatePayload, id);
  await h.run(admin2, 'setSensitiveLock', true, false);
  assert.equal((await get(admin)).sample.cost, undefined);
  assert.equal((await get(admin)).user.sensitiveView, false);
  assert.equal(JSON.stringify(await h.run(admin, 'getSnapshot')).includes('175.11'), false);
  assert.equal((await create(h, admin, privatePayload, id)).id, created.id);
  await h.run(admin, 'saveSample', { cost: 'OVERRIDE' }, sample.id);
  assert.equal((await h.raw(admin2, 'setSensitiveLock', [false,true])).ok, false);
  await h.run(admin, 'setSensitiveLock', false, true);
  assert.equal((await get(admin)).sample.cost, '175.11');
  assert.equal((await get(admin2)).sample.cost, undefined);
  assert.equal((await get(buyer)).sample.cost, undefined);
  h.patch(data => { data.state.users.find(user => user.id === secondaryId).sensitiveView = true; });
  assert.equal((await get(admin2)).sample.cost, '175.11');
  await h.run(admin, 'setMemberActive', secondaryId, false);
  assert.equal((await h.raw(admin2, 'getSample', [sample.id])).ok, false);
  await h.run(admin, 'setMemberActive', secondaryId, true, 'admin');
  assert.equal((await get(admin2)).sample.cost, undefined);
  const audit = (await h.run(admin, 'getSnapshot')).logs.filter(log => log.objectId === 'sensitive-lock');
  assert.equal(audit.length, 2);
});

test('sample progress notes are scoped, retry-safe, retained on archive and only visible in authorized history', async () => {
  const { h, sample } = await seed(2);
  await h.run(admin, 'addUser', { name: '同事', role: 'internalBuyer', openId: buyer2 });
  const get = who => h.run(who, 'getSample', sample.id);
  const scope = (await get(buyer)).detailScope;
  const key = 'detail-progress-20261125';
  const note = '收到封样实物，包装检查完成';
  const write = (who, value, op, target) => h.raw(who, 'addSampleNote', [sample.id, value, op, target]);
  assert.equal((await write(buyer2, note, key, (await get(buyer2)).detailScope)).ok, false);
  assert.equal((await write(buyer, note, key, 'stale')).code, 'SCOPE');
  assert.equal((await write(buyer, 'x'.repeat(501), key, scope)).ok, false);
  assert.equal((await write(buyer, note, key, scope)).ok, true);
  assert.equal((await write(buyer, note, key, scope)).ok, true);
  assert.equal((await write(buyer, '其他事件', key, scope)).code, 'CONFLICT');
  const notes = (await get(admin)).logs.filter(event => event.action === '样品进展');
  assert.equal(notes.length, 1);
  assert.equal(notes[0].detail, note);
  assert.ok(notes[0].actorId && notes[0].time);
  assert.equal(JSON.stringify(await get(buyer2)).includes(note), false);
  assert.equal(JSON.stringify(await h.run(buyer2, 'getSnapshot')).includes(note), false);
  await h.run(admin, 'deleteSample', sample.id);
  const history = await get(admin);
  assert.ok(history.logs.some(event => event.id === notes[0].id));
  assert.equal((await write(admin, note, 'detail-after-archive-2026', history.detailScope)).ok, false);
});

test('shelf names and QR references stay stable across maintenance, archived stock blocks removal and old labels stay retired', async () => {
  const { h, sample } = await seed(2);
  const write = command => h.run(admin, 'maintainShelf', command);
  const denied = command => h.raw(admin, 'maintainShelf', [command]);
  assert.equal((await h.raw(buyer, 'maintainShelf', [{ operation: 'add', name: 'B-4' }])).ok, false);
  const row = await write({ operation: 'add', name: ' B-4 ' });
  const code = 'senche://shelf/' + row.id;
  assert.deepEqual((await h.run(buyer, 'resolveCode', code)).samples, []);
  assert.equal((await denied({ operation: 'add', name: 'B-4' })).ok, false);
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: row.id }], C('shelves'));
  await write({ operation: 'rename', id: row.id, previousName: 'B-4', name: 'C-12' });
  const details = (await h.run(admin, 'getSample', sample.id)).sample;
  assert.equal(details.units[0].shelfName, 'C-12');
  assert.equal(details.receipts[0].shelfName, 'B-4');
  assert.equal((await h.run(admin, 'resolveCode', code)).shelfId, row.id);
  const remove = { operation: 'remove', id: row.id, previousName: 'C-12' };
  assert.equal((await denied(remove)).ok, false);
  await h.run(admin, 'deleteSample', sample.id);
  assert.equal((await denied(remove)).ok, false);
  await h.run(admin, 'disposeUnits', sample.id, details.units.map(unit => unit.id), 'consumed', '已消耗');
  await write(remove);
  assert.deepEqual(await h.run(buyer, 'resolveCode', code), { kind: 'deletedShelf' });
  const replacement = await write({ operation: 'add', name: 'C-12' });
  assert.notEqual(replacement.id, row.id);
  assert.deepEqual(await h.run(buyer, 'resolveCode', code), { kind: 'deletedShelf' });
  const reader = (await h.run(buyer, 'getSnapshot')).user;
  assert.equal((await h.raw(buyer, 'recordCameraScan', ['shelf', row.id, reader.id, 'scan-retired-shelf-0001'])).ok, false);
  await h.run(buyer, 'recordCameraScan', 'shelf', replacement.id, reader.id, 'scan-active-shelf-00002');
  const snapshot = await h.run(admin, 'getSnapshot');
  assert.equal(snapshot.logs.filter(event => event.action === '扫码查询' && event.objectId === replacement.id).length, 1);
  assert.ok(!snapshot.shelves.some(shelf => shelf.id === row.id));
  const audit = snapshot.logs.find(log => log.objectId === row.id && log.action === '重命名货架');
  assert.deepEqual(audit.changes, [{ field: '货架名称', before: 'B-4', after: 'C-12' }]);
  assert.ok(!(await h.run(admin, 'getSample', sample.id)).shelves.some(shelf => shelf.id === row.id));
});

test('dedicated demo rejects unlisted native entries, including simultaneous QR and list requests', async () => {
  const h = harness({ demoRelease: release, imageDirectory: release.imageDirectory, filePrefix: storage,
    legacyEnrollment: false, target: () => release });
  const invoke = (OPENID, action, ...args) => h.invoke(demoEvent(action, args), { ...demoContext, OPENID });
  const before = h.doc();
  const replies = await Promise.all([invoke(unknown, 'getSnapshot'), invoke(unknown, 'getSample', 'sample-1'),
    invoke(buyer2, 'resolveCode', 'senche://shelf/shelf-a')]);
  for (const result of replies) assert.equal(result.code, 'PHONE_REQUIRED');
  assert.deepEqual((await invoke(unknown, 'joinStatus')).data, { status: 'phoneRequired', phoneVerified: false });
  assert.deepEqual(h.doc(), before);
  assert.equal((await invoke(admin, 'getSnapshot')).data.user.role, 'admin');
  h.patch(data => { delete data.people; });
  assert.equal((await invoke(admin, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await invoke(admin, 'issueWebLogin')).code, 'WEB_SESSION');
});

test('warehouse admission and immutable submitter scope cover direct detail, QR, shelf units, counts and contacts', async () => {
  const { h, sample } = await seed(2);
  await h.run(admin, 'addUser', { name: '外部买手', role: 'buyer', openId: buyer2 });
  const staffOpenId = 'openid-internal-000000000000';
  await h.run(admin, 'addUser', { name: '内部买手', role: 'internalBuyer', openId: staffOpenId });
  await h.run(admin, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }], C('access'));
  const qr = await h.run(admin, 'getOrCreateSampleQr', sample.id);
  const staff = await h.run(staffOpenId, 'getSample', sample.id);
  assert.equal(staff.sample.canEdit, false);
  assert.equal(staff.presentationMode, false);
  const other = await h.run(buyer2, 'getSnapshot');
  h.patch(data => { data.state.samples[0].ownerId = other.user.id; });
  const restricted = await h.run(buyer2, 'getSnapshot', { thumbnails: true });
  assert.deepEqual(restricted.samples, []);
  for (const key of ['logs', 'tasks', 'parcels', 'unclaimedExceptions']) assert.deepEqual(restricted[key], []);
  assert.equal((await h.run(buyer2, 'getCreateRequestResult', 'create-receipt-0001')).status, 'pending');
  assert.equal((await h.run(buyer, 'getCreateRequestResult', 'create-receipt-0001')).canOpen, true);
  assert.deepEqual(restricted.users.map(u => u.id), [other.user.id]);
  assert.equal(restricted.counts.stock, 0);
  assert.equal(restricted.shelves.find(s => s.id === 'shelf-a').stockQuantity, 0);
  for (const code of [sample.id, qr.payload, staff.sample.units[0].code]) assert.equal(await h.run(buyer2, 'resolveCode', code), null);
  assert.equal(await h.run(buyer2, 'getSample', sample.id), null);
  assert.equal((await h.raw(buyer2, 'saveSample', [fields, sample.id])).ok, false);
  assert.equal((await h.run(buyer, 'getSample', sample.id)).sample.id, sample.id);
  assert.equal((await h.raw(staffOpenId, 'saveSample', [fields, sample.id])).ok, false);
  assert.ok((await create(h, staffOpenId, fields, 'internal-create-001')).id);
});
