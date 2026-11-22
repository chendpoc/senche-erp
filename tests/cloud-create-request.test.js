const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createHandler, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler');

const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const buyer2 = 'openid-buyer2-000000000000000';
const fields = { name: '测试杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 2, carrier: '顺丰速运', trackingNo: 'CDPF11-TEST', images: [] };
const SEALED = { status: 'rejectedFinal', reason: 'closedBeforeCommit' };

function defer() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }

function harness() {
  let doc = { revision: 0, bootstrapOpenId: admin };
  const gates = [];
  const control = { alwaysConflict: false };
  const handler = createHandler({
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      const gate = gates.shift();
      if (gate) { gate.reached.resolve(); await gate.release.promise; }
      if (control.alwaysConflict || doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
  });
  const raw = (openId, action, args) => handler({ action, args }, { OPENID: openId, APPID: APP_ID, ENV: 'isolated-test-env' });
  async function run(openId, action, ...args) {
    const result = await raw(openId, action, args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  }
  // 直接改写已落库 payload：构造旧形状记录、预置额度占用与接近容量的文档
  const patch = (mutate) => { const data = JSON.parse(doc.payload); mutate(data); doc = { ...doc, payload: JSON.stringify(data) }; };
  const gate = () => { const entry = { reached: defer(), release: defer() }; gates.push(entry); return entry; };
  const payload = () => JSON.parse(doc.payload);
  return { raw, run, doc: () => doc, state: () => payload().state, payload, patch, gate, control };
}

async function mount() {
  const h = harness();
  await h.run(admin, 'getSnapshot');
  await h.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  await h.run(admin, 'addUser', { name: '买手二', role: 'buyer', openId: buyer2 });
  return h;
}

const memberId = (h, name) => h.state().users.find((user) => user.name === name).id;

// 旧版云函数的建档分支：读到任何记录都只按 args[0] 的摘要比对，命中即回 {id}
function legacyInFlight(entry, args0) {
  const digest = createHash('sha256').update(JSON.stringify(args0 || {})).digest('hex');
  if (!entry) return { created: true };
  if (entry.digest !== digest) return { code: 'CONFLICT' };
  return { data: { id: entry.id } };
}

test('a legacy create without an archive is refused instead of minting another same-name type', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const rejected = await h.raw(buyer, 'saveSample', [fields, '', 'create-legacy-0000001']);
  assert.equal(rejected.ok, false);
  assert.match(rejected.message, /升级小程序/);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.length, 0);
  assert.equal(h.state().types.length, 0);
  assert.deepEqual(h.payload().createRequests, {});
});

test('explicit useExisting keeps one archive and its scan ownership across shipments', async () => {
  const h = await mount();
  const first = await h.run(admin, 'saveSample', { ...fields, quantity: 5 }, '', 'create-archive-000001', { intent: 'createNew' });
  const second = await h.run(buyer, 'saveSample', { ...fields, typeId: first.typeId, quantity: 1 }, '', 'create-archive-000002', { intent: 'useExisting' });
  assert.equal(h.state().types.length, 1);
  assert.equal(second.typeId, first.typeId);
  const scan = await h.run(admin, 'resolveCode', h.state().types[0].code);
  assert.equal(scan.kind, 'type');
  assert.deepEqual(scan.samples.map((sample) => sample.id).sort(), [first.id, second.id].sort());
});

test('same-name creation needs an explicit candidate review and writes nothing before it', async () => {
  const h = await mount();
  await h.run(admin, 'saveSample', fields, '', 'create-candidate-0001', { intent: 'createNew' });
  const revision = h.doc().revision;
  const before = h.payload();
  const review = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-candidate-0002', { intent: 'createNew' });
  assert.equal(review.status, 'needsReview');
  assert.equal(review.reason, 'candidatesFound');
  assert.equal(review.candidates.length, 1);
  // 候选行给的是可见辨认字段与已上架可用件，不是任意库存数
  assert.equal(review.candidates[0].availableQuantity, 0);
  assert.equal(review.candidates[0].name, '测试杯');
  assert.equal(review.candidates[0].spec, '350 mL');
  assert.equal(review.candidates[0].selectable, true);
  assert.equal(review.candidates[0].archived, false);
  assert.match(review.candidates[0].code, /^YP-/);
  assert.match(review.reviewToken, /^[0-9a-f]{64}$/);
  assert.equal(h.doc().revision, revision);
  assert.deepEqual(h.payload(), before);
  const created = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-candidate-0002', { intent: 'createNew', review: review.reviewToken });
  assert.ok(created.id);
  assert.equal(h.state().types.length, 2);
});

test('a candidate set that changed after review is re-prompted and still writes nothing', async () => {
  const h = await mount();
  const seeded = await h.run(admin, 'saveSample', fields, '', 'create-change-0000001', { intent: 'createNew' });
  assert.ok(seeded.id);
  const review = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-change-0000002', { intent: 'createNew' });
  assert.equal(review.status, 'needsReview');
  // 另一位成员自行核对后也建了同名新档案，候选集合随即变化
  const own = await h.run(admin, 'saveSample', { ...fields, trackingNo: 'OTHER' }, '', 'create-change-0000003', { intent: 'createNew' });
  await h.run(admin, 'saveSample', { ...fields, trackingNo: 'OTHER' }, '', 'create-change-0000003', { intent: 'createNew', review: own.reviewToken });
  assert.equal(h.state().types.length, 2);
  const revision = h.doc().revision;
  const stale = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-change-0000002', { intent: 'createNew', review: review.reviewToken });
  assert.equal(stale.status, 'needsReview');
  assert.equal(stale.reason, 'candidatesChanged');
  assert.equal(stale.candidates.length, 2);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.length, 2);
});

test('mixing intents or omitting the archive is refused without writes', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const existing = await h.run(admin, 'saveSample', fields, '', 'create-intent-0000001', { intent: 'createNew' });
  const afterSeed = h.doc().revision;
  const noArchive = await h.raw(buyer, 'saveSample', [{ ...fields, typeId: '' }, '', 'create-intent-0000002', { intent: 'useExisting' }]);
  assert.equal(noArchive.code, 'REJECTED');
  assert.match(noArchive.message, /请选择有效的规格档案/);
  const mixed = await h.raw(buyer, 'saveSample', [{ ...fields, typeId: existing.typeId }, '', 'create-intent-0000003', { intent: 'createNew' }]);
  assert.equal(mixed.code, 'REJECTED');
  assert.match(mixed.message, /不能同时选用已有档案/);
  assert.equal(h.doc().revision, afterSeed);
  assert.ok(revision < afterSeed);
  assert.deepEqual(Object.keys(h.payload().createRequests), [`${memberId(h, '仓库管理员')}:create-intent-0000001`]);
});

test('same request id replays the committed shipment and changed content conflicts', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-replay-0000001', { intent: 'createNew' });
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'saveSample', fields, '', 'create-replay-0000001', { intent: 'createNew' }), { status: 'committed', id: created.id, canOpen: true });
  assert.equal(h.doc().revision, revision);
  const conflicted = await h.raw(buyer, 'saveSample', [{ ...fields, quantity: 3 }, '', 'create-replay-0000001', { intent: 'createNew' }]);
  assert.equal(conflicted.code, 'CONFLICT');
  assert.equal(h.state().samples.length, 1);
});

test('a legacy success record replays through the new protocol because intent stays outside args[0]', async () => {
  const h = await mount();
  const seed = await h.run(admin, 'saveSample', fields, '', 'create-records-000001', { intent: 'createNew' });
  const legacy = await h.run(buyer, 'saveSample', { ...fields, typeId: seed.typeId }, '', 'create-records-000002');
  const stored = h.payload().createRequests[`${memberId(h, '买手')}:create-records-000002`];
  assert.deepEqual(Object.keys(stored).sort(), ['digest', 'id']);
  const replay = await h.run(buyer, 'saveSample', { ...fields, typeId: seed.typeId }, '', 'create-records-000002', { intent: 'useExisting' });
  assert.deepEqual(replay, { status: 'committed', id: legacy.id, canOpen: true });
  assert.equal(h.state().samples.length, 2);
});

test('a legacy in-flight function reading a new success record gets CONFLICT, never an empty id', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-inflight-00001', { intent: 'createNew' });
  const stored = h.payload().createRequests[`${memberId(h, '买手')}:create-inflight-00001`];
  assert.equal(stored.status, 'committed');
  const answer = legacyInFlight(stored, fields);
  assert.equal(answer.code, 'CONFLICT');
  assert.equal(answer.data, undefined);
  assert.equal(h.state().samples.length, 1);
  assert.equal(created.id, stored.id);
});

test('reading the original number is read-only and never initializes the warehouse', async () => {
  const h = harness();
  const setup = await h.raw(admin, 'getCreateRequestResult', ['create-bootstrap-0001']);
  assert.equal(setup.code, 'SETUP');
  assert.equal(h.doc().revision, 0);
  assert.equal(h.doc().payload, undefined);
  const sealedSetup = await h.raw(admin, 'sealCreateRequest', ['create-bootstrap-0001']);
  assert.equal(sealedSetup.code, 'SETUP');
  assert.equal(h.doc().payload, undefined);
  await h.run(admin, 'getSnapshot');
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(admin, 'getCreateRequestResult', 'create-absent-0000001'), { status: 'pending' });
  assert.equal(h.doc().revision, revision);
  assert.equal((await h.raw(admin, 'getCreateRequestResult', ['short'])).code, 'ACTION');
});

test('another member cannot see or terminate someone else original request', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-namespace-0001', { intent: 'createNew' });
  const other = await h.run(buyer2, 'getCreateRequestResult', 'create-namespace-0001');
  assert.deepEqual(other, { status: 'pending' });
  const sealed = await h.run(buyer2, 'sealCreateRequest', 'create-namespace-0001');
  assert.deepEqual(sealed, SEALED);
  const requests = h.payload().createRequests;
  assert.deepEqual(requests[`${memberId(h, '买手二')}:create-namespace-0001`], SEALED);
  assert.equal(requests[`${memberId(h, '买手')}:create-namespace-0001`].id, created.id);
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-namespace-0001'), { status: 'committed', id: created.id, canOpen: true });
});

test('sealing an unfinished request appends only a minimal terminal entry', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const before = h.payload();
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-never-sent-0001'), SEALED);
  const after = h.payload();
  assert.equal(h.doc().revision, revision + 1);
  // 业务状态、类型、寄样、库存、序号全部不变（userId 是既有行为：每次写入都记录当前操作人）
  ['samples', 'types', 'units', 'receipts', 'parcels', 'exceptions', 'logs', 'shelves', 'users'].forEach((name) => {
    assert.deepEqual(after.state[name], before.state[name], name);
  });
  assert.equal(after.state.sequence, before.state.sequence);
  assert.equal(after.state.logSequence, before.state.logSequence);
  assert.deepEqual(after.createRequests, { [`${memberId(h, '买手')}:create-never-sent-0001`]: SEALED });
  // 重复封存不再推进 revision，也不新增记录
  await h.run(buyer, 'sealCreateRequest', 'create-never-sent-0001');
  assert.equal(h.doc().revision, revision + 1);
  assert.equal((await h.run(buyer, 'getCreateRequestResult', 'create-never-sent-0001')).status, 'rejectedFinal');
  // 封存后同号提交：新协议拿结构化终态，旧客户端拿 CONFLICT，都不写业务
  assert.deepEqual(await h.run(buyer, 'saveSample', { ...fields, quantity: 1 }, '', 'create-never-sent-0001', { intent: 'createNew' }), SEALED);
  assert.equal((await h.raw(buyer, 'saveSample', [{ ...fields, quantity: 1 }, '', 'create-never-sent-0001'])).code, 'CONFLICT');
  assert.equal(h.state().samples.length, 0);
  // 只有明确换新编号才能重新建档
  const next = await h.run(buyer, 'saveSample', { ...fields, quantity: 1 }, '', 'create-never-sent-0002', { intent: 'createNew' });
  assert.ok(next.id);
});

test('sealing an already committed request replays the shipment instead of adding a terminal state', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-committed-0001', { intent: 'createNew' });
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-committed-0001'), { status: 'committed', id: created.id, canOpen: true });
  assert.equal(h.doc().revision, revision);
  assert.equal(h.payload().createRequests[`${memberId(h, '买手')}:create-committed-0001`].status, 'committed');
});

test('a corrupt record is reported as unverifiable and never overwritten', async () => {
  const h = await mount();
  h.patch((data) => { data.createRequests[`${memberId(h, '买手')}:create-corrupt-000001`] = { digest: 'not-a-digest', id: '' }; });
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-corrupt-000001'), { status: 'pending', reason: 'unverifiable' });
  const write = await h.raw(buyer, 'saveSample', [fields, '', 'create-corrupt-000001', { intent: 'createNew' }]);
  assert.equal(write.code, 'CONFLICT');
  assert.match(write.message, /无法核实/);
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-corrupt-000001'), { status: 'pending', reason: 'unverifiable' });
  assert.equal(h.doc().revision, revision);
  assert.deepEqual(h.payload().createRequests[`${memberId(h, '买手')}:create-corrupt-000001`], { digest: 'not-a-digest', id: '' });
});

test('an ordinary validation rejection is not a terminal state and keeps the number usable', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const rejected = await h.raw(buyer, 'saveSample', [{ ...fields, quantity: 0 }, '', 'create-plain-00000001', { intent: 'createNew' }]);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'REJECTED');
  assert.match(rejected.message, /数量应为1至10000的整数/);
  assert.equal(h.doc().revision, revision);
  assert.deepEqual(h.payload().createRequests, {});
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-plain-00000001'), { status: 'pending' });
  const ok = await h.run(buyer, 'saveSample', { ...fields, quantity: 1 }, '', 'create-plain-00000001', { intent: 'createNew' });
  assert.ok(ok.id);
  assert.equal(h.state().samples.length, 1);
});

test('seal first makes the stale create refuse without any business write', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const gate = h.gate();
  const inFlight = h.raw(buyer, 'saveSample', [fields, '', 'create-race-00000001', { intent: 'createNew' }]);
  await gate.reached.promise;
  assert.equal((await h.run(buyer, 'sealCreateRequest', 'create-race-00000001')).status, 'rejectedFinal');
  gate.release.resolve();
  const landed = await inFlight;
  assert.deepEqual(landed, { ok: true, data: SEALED });
  assert.equal(h.state().samples.length, 0);
  assert.equal(h.state().types.length, 0);
  assert.equal(h.doc().revision, revision + 1);
});

test('create first makes the stale seal replay the committed shipment', async () => {
  const h = await mount();
  const gate = h.gate();
  const sealing = h.raw(buyer, 'sealCreateRequest', ['create-race-00000002']);
  await gate.reached.promise;
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-race-00000002', { intent: 'createNew' });
  gate.release.resolve();
  const sealResult = await sealing;
  assert.deepEqual(sealResult.data, { status: 'committed', id: created.id, canOpen: true });
  const requests = h.payload().createRequests;
  assert.equal(Object.keys(requests).length, 1);
  assert.equal(requests[`${memberId(h, '买手')}:create-race-00000002`].status, 'committed');
  assert.equal(h.state().samples.length, 1);
});

test('seal quota and payload capacity refuse with zero writes and keep the original number', async () => {
  const h = await mount();
  const buyerId = memberId(h, '买手');
  h.patch((data) => {
    for (let i = 0; i < 32; i += 1) data.createRequests[`${buyerId}:create-preset-${String(i).padStart(6, '0')}`] = SEALED;
  });
  const revision = h.doc().revision;
  const before = h.payload();
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-quota-00000001'), { status: 'pending', reason: 'capacity', code: 'CAPACITY' });
  assert.deepEqual(h.payload(), before);
  assert.equal(h.doc().revision, revision);
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-quota-00000001'), { status: 'pending' });
});

test('the warehouse-wide seal quota is enforced before any write', async () => {
  const h = await mount();
  h.patch((data) => {
    for (let i = 0; i < 128; i += 1) data.createRequests[`user-${200 + i}:create-workspace-${String(i).padStart(4, '0')}`] = SEALED;
  });
  const revision = h.doc().revision;
  const before = h.payload();
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-workspace-0001'), { status: 'pending', reason: 'capacity', code: 'CAPACITY' });
  assert.deepEqual(h.payload(), before);
  assert.equal(h.doc().revision, revision);
});

test('seal CAS retries that never win return a structured conflict instead of a generic error', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  h.control.alwaysConflict = true;
  const result = await h.raw(buyer, 'sealCreateRequest', ['create-conflict-00001']);
  h.control.alwaysConflict = false;
  assert.deepEqual(result, { ok: true, data: { status: 'pending', reason: 'conflict', code: 'CONFLICT' } });
  assert.equal(h.doc().revision, revision);
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-conflict-00001'), { status: 'pending' });
});

test('a document close to the 384 KiB payload limit refuses the seal without writes', async () => {
  const h = await mount();
  h.patch((data) => { data.padding = 'x'.repeat(400 * 1024); });
  const revision = h.doc().revision;
  assert.deepEqual(await h.run(buyer, 'sealCreateRequest', 'create-capacity-00001'), { status: 'pending', reason: 'capacity', code: 'CAPACITY' });
  assert.equal(h.doc().revision, revision);
  assert.equal(h.payload().createRequests[`${memberId(h, '买手')}:create-capacity-00001`], undefined);
});

test('archiving keeps the original terminal fact, its scan ownership and the stock count', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', { ...fields, quantity: 5 }, '', 'create-scan-00000001', { intent: 'createNew' });
  await h.run(buyer, 'shipSample', created.id);
  await h.run(admin, 'receiveSamples', [{ id: created.id, quantity: 5, shelfId: 'shelf-a' }], 'receive-cdpf11-000001');
  const typeCode = h.state().types[0].code;
  assert.equal((await h.run(admin, 'getSnapshot')).counts.stock, 5);
  await h.run(admin, 'deleteSample', created.id);
  // 归档后本人仍查到成功事实，但当前打不开；不会因此换号重建
  assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', 'create-scan-00000001'), { status: 'committed', id: created.id, canOpen: false });
  const scan = await h.run(admin, 'resolveCode', typeCode);
  assert.equal(scan.kind, 'type');
  assert.equal(scan.units.length, 5);
  // 同号重放仍是原寄样：不换号重建，也不新增类型（归档后也能回放成功事实）
  const replay = await h.run(buyer, 'saveSample', { ...fields, quantity: 5 }, '', 'create-scan-00000001', { intent: 'createNew' });
  assert.equal(replay.id, created.id);
  assert.equal(h.state().samples.length, 1);
  assert.equal(h.state().types.length, 1);
});

// —— 复评 01a20564 的 P1 项：档案资格、规格、令牌绑定、坏形状与判定顺序 ——

test('an archived or private profile is never offered for a new shipment but keeps its history', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', { ...fields, quantity: 5 }, '', 'create-profile-0001', { intent: 'createNew' });
  await h.run(buyer, 'shipSample', created.id);
  await h.run(admin, 'receiveSamples', [{ id: created.id, quantity: 5, shelfId: 'shelf-a' }], 'receive-profile-00001');
  const typeId = h.state().types[0].id;
  const typeCode = h.state().types[0].code;
  assert.equal(h.state().types[0].spec, '350 mL');
  await h.run(admin, 'updateType', typeId, { archived: true });
  // 候选仍提示同名档案存在，但不可选用；确认是不同款或规格后才能新建
  const review = await h.run(buyer, 'saveSample', { ...fields, spec: '500 mL', quantity: 1 }, '', 'create-profile-0002', { intent: 'createNew' });
  assert.equal(review.status, 'needsReview');
  assert.equal(review.candidates[0].id, typeId);
  assert.equal(review.candidates[0].archived, true);
  assert.equal(review.candidates[0].selectable, false);
  const archived = await h.raw(buyer, 'saveSample', [{ ...fields, typeId, quantity: 1 }, '', 'create-profile-0003', { intent: 'useExisting' }]);
  assert.equal(archived.code, 'REJECTED');
  assert.match(archived.message, /已归档/);
  const next = await h.run(buyer, 'saveSample', { ...fields, spec: '500 mL', quantity: 1 }, '', 'create-profile-0002', { intent: 'createNew', review: review.reviewToken });
  assert.equal(next.typeId !== typeId, true);
  // 归档档案的既有寄样、扫码与库存归属照常
  const scan = await h.run(admin, 'resolveCode', typeCode);
  assert.equal(scan.kind, 'type');
  assert.equal(scan.units.length, 5);
  assert.equal((await h.run(admin, 'getSnapshot')).types.find((type) => type.id === typeId).selectable, false);
});

test('a private colleague profile is invisible in snapshot, candidates, selection and errors', async () => {
  const h = await mount();
  const created = await h.run(admin, 'saveSample', fields, '', 'create-private-00001', { intent: 'createNew' });
  await h.run(admin, 'updateType', created.typeId, { visibility: 'private' });
  assert.ok(!(await h.run(buyer, 'getSnapshot')).types.some((type) => type.id === created.typeId));
  assert.ok((await h.run(admin, 'getSnapshot')).types.some((type) => type.id === created.typeId));
  // 无权档案不出现在候选里，也不影响提示：买家直接建自己的同名档案
  const create = await h.run(buyer, 'saveSample', { ...fields, spec: '500 mL' }, '', 'create-private-00002', { intent: 'createNew' });
  assert.ok(create.id);
  // 直接选用无权档案：与「档案不存在」同一提示，不暴露其存在
  const denied = await h.raw(buyer, 'saveSample', [{ ...fields, typeId: created.typeId }, '', 'create-private-00003', { intent: 'useExisting' }]);
  assert.equal(denied.code, 'REJECTED');
  assert.match(denied.message, /请选择有效的规格档案/);
  // 档案可见范围只允许管理员修改
  const buyerPatch = await h.raw(buyer, 'updateType', [created.typeId, { visibility: 'public' }]);
  assert.equal(buyerPatch.code, 'REJECTED');
});

test('a confirmed review is bound to the normalized profile and to the current candidate set', async () => {
  const h = await mount();
  const seeded = await h.run(admin, 'saveSample', fields, '', 'create-bound-0000001', { intent: 'createNew' });
  const review = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-bound-0000002', { intent: 'createNew' });
  assert.equal(review.status, 'needsReview');
  // 同一令牌换成另一个规格：规范化档案资料已变，必须重新核对且零写入
  const revision = h.doc().revision;
  const otherSpec = await h.run(buyer, 'saveSample', { ...fields, spec: '500 mL', quantity: 3 }, '', 'create-bound-0000002', { intent: 'createNew', review: review.reviewToken });
  assert.equal(otherSpec.status, 'needsReview');
  assert.equal(otherSpec.reason, 'candidatesChanged');
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().types.length, 1);
  // 候选因权限变化而消失时，已确认集合也必须重新核对
  await h.run(admin, 'updateType', seeded.typeId, { visibility: 'private' });
  const afterPolicy = h.doc().revision;
  const vanished = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-bound-0000002', { intent: 'createNew', review: otherSpec.reviewToken });
  assert.equal(vanished.status, 'needsReview');
  assert.deepEqual(vanished.candidates, []);
  assert.equal(vanished.reviewToken, '');
  assert.equal(h.doc().revision, afterPolicy);
  // 无候选时再确认一次即可用同一编号新建
  const created = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-bound-0000002', { intent: 'createNew', review: '' });
  assert.ok(created.id);
  assert.equal(h.state().samples.length, 2);
});

test('a review token issued for another member or request number is not accepted', async () => {
  const h = await mount();
  await h.run(admin, 'saveSample', fields, '', 'create-token-0000001', { intent: 'createNew' });
  const review = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-token-0000002', { intent: 'createNew' });
  assert.equal(review.status, 'needsReview');
  // 换人、换号都不能复用同一个确认令牌
  const otherMember = await h.run(buyer2, 'saveSample', { ...fields, quantity: 3 }, '', 'create-token-0000002', { intent: 'createNew', review: review.reviewToken });
  assert.equal(otherMember.status, 'needsReview');
  const otherNumber = await h.run(buyer, 'saveSample', { ...fields, quantity: 3 }, '', 'create-token-0000003', { intent: 'createNew', review: review.reviewToken });
  assert.equal(otherNumber.status, 'needsReview');
  assert.equal(h.state().types.length, 1);
});

test('unrecognized record shapes are never reported as success nor treated as an empty slot', async () => {
  const h = await mount();
  const buyerId = memberId(h, '买手');
  h.patch((data) => {
    data.createRequests[`${buyerId}:create-shape-0001`] = { status: 'committed', digestVersion: 99, digest: 'a'.repeat(64), id: 'sample-1' };
    data.createRequests[`${buyerId}:create-shape-0002`] = { digest: 'b'.repeat(64), id: null };
    data.createRequests[`${buyerId}:create-shape-0003`] = null;
    data.createRequests[`${buyerId}:create-shape-0004`] = { status: 'committed', digestVersion: 2, digest: 'c'.repeat(64), id: 42 };
  });
  const revision = h.doc().revision;
  for (const suffix of ['0001', '0002', '0003', '0004']) {
    assert.deepEqual(await h.run(buyer, 'getCreateRequestResult', `create-shape-${suffix}`), { status: 'pending', reason: 'unverifiable' }, suffix);
  }
  // 坏条目不可覆盖：写入前就按无法核实拒绝，零写入
  const write = await h.raw(buyer, 'saveSample', [fields, '', 'create-shape-0003', { intent: 'createNew' }]);
  assert.equal(write.code, 'CONFLICT');
  assert.match(write.message, /无法核实/);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.length, 0);
});

test('the original number terminal is reported before the new intent shape is judged', async () => {
  const h = await mount();
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-order-0000001', { intent: 'createNew' });
  const committed = await h.raw(buyer, 'saveSample', [fields, '', 'create-order-0000001', 'bogus']);
  assert.equal(committed.code, 'CONFLICT');
  assert.match(committed.message, /按原编号查询结果/);
  await h.run(buyer, 'sealCreateRequest', 'create-order-0000002');
  const sealed = await h.raw(buyer, 'saveSample', [fields, '', 'create-order-0000002', 'bogus']);
  assert.equal(sealed.code, 'CONFLICT');
  assert.match(sealed.message, /已用于其他内容/);
  // 只有真正没有终态时才按意图形状拒绝
  const absent = await h.raw(buyer, 'saveSample', [fields, '', 'create-order-0000003', 'bogus']);
  assert.equal(absent.code, 'ACTION');
  assert.match(absent.message, /建档意图无效/);
  assert.equal(h.state().samples.length, 1);
  assert.equal(h.state().samples[0].id, created.id);
});

test('the new profile requires a recognizable specification and keeps it on the archive', async () => {
  const h = await mount();
  const revision = h.doc().revision;
  const missing = await h.raw(buyer, 'saveSample', [{ ...fields, spec: '  ' }, '', 'create-spec-0000001', { intent: 'createNew' }]);
  assert.equal(missing.code, 'REJECTED');
  assert.match(missing.message, /请填写可辨认规格/);
  assert.equal(h.doc().revision, revision);
  const created = await h.run(buyer, 'saveSample', fields, '', 'create-spec-0000002', { intent: 'createNew' });
  assert.equal(h.state().types.find((type) => type.id === created.typeId).spec, '350 mL');
  assert.deepEqual(h.state().types[0].category, ['家居生活', '杯壶器皿']);
  // 旧档案没有规格字段时显示「规格未登记」，仍可按名称核对
  h.patch((data) => { delete data.state.types[0].spec; delete data.state.types[0].category; });
  const state = await h.run(buyer, 'getSnapshot');
  assert.equal(state.types[0].spec, '');
});

test('the snapshot advertises the create protocol so an old server is detected', async () => {
  const h = await mount();
  const state = await h.run(buyer, 'getSnapshot');
  assert.equal(state.createProtocol, 2);
  assert.ok(state.workspace.id && state.workspace.memberId && state.workspace.accountId);
});

test('the compatibility switch stops old-client creation without a redeploy', async () => {
  const handlerPath = require.resolve('../cloudfunctions/sencheWarehouse/handler');
  const original = require.cache[handlerPath];
  process.env.SENCHE_LEGACY_CREATE = 'block';
  delete require.cache[handlerPath];
  let blocked;
  try {
    const { createHandler: fresh } = require(handlerPath);
    let doc = { revision: 0, bootstrapOpenId: admin };
    const handler = fresh({ read: async () => structuredClone(doc), commit: async (revision, payload) => { if (doc.revision !== revision) return false; doc = { revision: revision + 1, payload }; return true; } });
    const call = (openId, action, args) => handler({ action, args }, { OPENID: openId, APPID: APP_ID, ENV: 'isolated-test-env' });
    await call(admin, 'getSnapshot');
    await call(admin, 'addUser', [{ name: '买手', role: 'buyer', openId: buyer }]);
    const seed = await call(admin, 'saveSample', [fields, '', 'create-switch-000001', { intent: 'createNew' }]);
    assert.equal(seed.ok, true, seed.message);
    blocked = await call(buyer, 'saveSample', [{ ...fields, typeId: seed.data.typeId }, '', 'create-switch-000002']);
    const explicit = await call(buyer, 'saveSample', [{ ...fields, typeId: seed.data.typeId }, '', 'create-switch-000003', { intent: 'useExisting' }]);
    assert.equal(explicit.ok, true, explicit.message);
  } finally {
    delete process.env.SENCHE_LEGACY_CREATE;
    require.cache[handlerPath] = original;
  }
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /升级小程序/);
});

test('two members with empty candidates: the loser re-reads the new archive and writes nothing', async () => {
  const h = await mount();
  const gate = h.gate();
  const inflight = h.raw(buyer, 'saveSample', [fields, '', 'create-tie-00000001', { intent: 'createNew' }]);
  await gate.reached.promise;
  // 另一位成员先落账同名档案，候选集合从空变为一条
  await h.run(buyer2, 'saveSample', fields, '', 'create-tie-00000002', { intent: 'createNew' });
  const revision = h.doc().revision;
  gate.release.resolve();
  const loser = await inflight;
  assert.equal(loser.ok, true, loser.message);
  assert.equal(loser.data.status, 'needsReview');
  assert.equal(loser.data.reason, 'candidatesFound');
  assert.equal(loser.data.candidates.length, 1);
  assert.equal(loser.data.candidates[0].selectable, true);
  assert.equal(h.doc().revision, revision);
  assert.equal(h.state().samples.length, 1);
  assert.equal(h.state().types.length, 1);
  assert.deepEqual(Object.keys(h.payload().createRequests), [`${memberId(h, '买手二')}:create-tie-00000002`]);
});
