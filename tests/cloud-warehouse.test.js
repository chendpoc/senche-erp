const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, configuredTarget, errorResult, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler');
const admin = 'openid-admin-0000000000000000';
const admin2 = 'openid-admin-0000000000000002';
const buyer = 'openid-buyer-0000000000000000';
const buyer2 = 'openid-buyer2-000000000000000';
const unknown = 'openid-unknown-00000000000000';
const fields = { name: '测试杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 2, carrier: '顺丰速运', trackingNo: 'CLOUD-TEST', images: [] };

function defer() { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; }

function harness({ gated = false } = {}) {
  let doc = { revision: 0, bootstrapOpenId: admin };
  const gates = [];
  const control = { failCommit: false };
  const handler = createHandler({
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      const gate = gated ? gates.shift() : null;
      if (gate) { gate.reached.resolve(); await gate.release.promise; }
      if (control.failCommit || doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
  });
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
  const raw = (openId, action, args, appId = APP_ID) => handler({ action, args: withScope(openId, action, args), role: 'admin', OPENID: admin }, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' });
  async function run(openId, action, ...args) {
    const result = await raw(openId, action, args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  }
  // 直接改写已落库 payload，用于构造旧形状记录
  const patch = (mutate) => { const data = JSON.parse(doc.payload); mutate(data); doc = { ...doc, payload: JSON.stringify(data) }; };
  const gate = () => { const entry = { reached: defer(), release: defer() }; gates.push(entry); return entry; };
  return { raw, run, doc: () => doc, patch, gate, control };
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

test('cloud bootstrap, native identity, shared receipt and membership revocation', async () => {
  const h = harness();
  assert.equal((await h.raw(unknown, 'getSnapshot')).code, 'MEMBERSHIP');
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
  assert.equal((await h.raw(buyer, 'receiveSamples', [entries, 'bad'])).code, 'REJECTED');
  await h.run(admin, 'receiveSamples', entries, C('valid'));
  assert.equal((await h.run(buyer, 'getSample', sample.id)).sample.stockQuantity, 2);
  await h.run(admin, 'handoverUser', member.id, 'admin');
  assert.equal((await h.raw(buyer, 'getSample', [sample.id])).code, 'MEMBERSHIP');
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
  assert.equal((await h.raw(unknown, 'getTarget')).code, 'MEMBERSHIP');
  assert.equal(h.doc().revision, revision);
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

test('buyer view keeps the note blanking and drops the operation fields', async () => {
  const { h, sample } = await seed(2);
  await h.run(admin, 'addUser', { name: '另一买手', role: 'buyer', openId: buyer2 });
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
