const { admitFixtureMembers, admittedFixtureDocument } = require('../scripts/demo/phone-fixture.cts');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHandler, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler');

// 原样 main@4d48cf0 的两份源码：哈希不符就说明快照被改写，回归失去意义
const FIXTURE = path.join(path.dirname(module.filename), 'fixtures', 'legacy-4d48cf0');
const SNAPSHOT = {
  'handler.js.txt': '0f575cfe4739bf902cb7be9bcfc5b5d519b46718dca26e0ccc153d92e195c147',
  'warehouse.js.txt': 'abe1a7751ab18fbb2ddbb39fca54b2f45bdabd1136fc6b10bdfe29031491f439',
};
const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const fields = { name: '互操作样品', category: ['家居生活', '杯壶器皿'], spec: '350 mL', supplier: '厂家', quantity: 2, carrier: '顺丰速运', trackingNo: 'LEGACY-INTEROP', images: [] };

function loadLegacy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'senche-legacy-'));
  for (const [name, hash] of Object.entries(SNAPSHOT)) {
    const source = fs.readFileSync(path.join(FIXTURE, name));
    assert.equal(createHash('sha256').update(source).digest('hex'), hash, `${name} 必须是 main@4d48cf0 的逐字节副本`);
    fs.writeFileSync(path.join(dir, name.replace(/\.txt$/, '')), source);
  }
  return { dir, legacy: require(path.join(dir, 'handler.js')) };
}

const { dir, legacy } = loadLegacy();
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

// 同一份文档同时供新版与原版 handler 读写：这是升级／回滚现场的真实关系
function world() {
  let doc = admittedFixtureDocument(admin);
  const deps = {
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload: admitFixtureMembers(payload) };
      return true;
    },
  };
  const current = createHandler({ ...deps, allowLegacyEnrollment: true });
  const original = legacy.createHandler(deps);
  const callWith = (handler, appId, openId, action, args) => handler({ action, args }, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' });
  const call = (openId, action, ...args) => callWith(current, APP_ID, openId, action, args);
  const callLegacy = (openId, action, ...args) => callWith(original, legacy.APP_ID, openId, action, args);
  const payload = () => JSON.parse(doc.payload);
  const scopeOf = (openId) => ({
    id: WORKSPACE_ID,
    memberId: payload().members[createHash('sha256').update(openId).digest('hex')],
    accountId: createHash('sha256').update(openId).digest('hex'),
  });
  const run = async (openId, action, ...args) => {
    const result = await call(openId, action, ...args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  };
  return { call, callLegacy, run, payload, scopeOf, revision: () => doc.revision, state: () => payload().state };
}

async function seeded() {
  const w = world();
  await w.run(admin, 'getSnapshot');
  await w.run(admin, 'addUser', { name: '买手', role: 'buyer', openId: buyer });
  return w;
}

test('the original handler reads the warehouse written by the new one but reports no create capability', async () => {
  const w = await seeded();
  const created = await w.run(buyer, 'saveSample', fields, '', 'create-interop-000001', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const snapshot = await w.callLegacy(buyer, 'getSnapshot');
  assert.equal(snapshot.ok, true, snapshot.message);
  assert.ok(snapshot.data.samples.some((sample) => sample.id === created.id));
  // 客户端识别旧云函数就是靠这两个能力标识缺失
  assert.equal(snapshot.data.createProtocol, undefined);
  assert.equal(snapshot.data.workspace, undefined);
});

test('a new success record is a conflict for the original handler and is never duplicated', async () => {
  const w = await seeded();
  const created = await w.run(buyer, 'saveSample', fields, '', 'create-interop-000002', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const revision = w.revision();
  // 旧版只对 args[0] 取摘要，新版记录的是规范化内容指纹：只能按冲突处理，不会回放成空 id
  const legacyReplay = await w.callLegacy(buyer, 'saveSample', fields, '', 'create-interop-000002');
  assert.equal(legacyReplay.ok, false);
  assert.equal(legacyReplay.code, 'CONFLICT');
  assert.equal(legacyReplay.data, undefined);
  assert.equal(w.revision(), revision);
  assert.equal(w.state().samples.length, 1);
  assert.equal(w.state().samples[0].id, created.id);
});

test('a sealed number is a conflict for the original handler and stays sealed', async () => {
  const w = await seeded();
  await w.run(buyer, 'sealCreateRequest', 'create-interop-000003', w.scopeOf(buyer));
  const revision = w.revision();
  const legacyReplay = await w.callLegacy(buyer, 'saveSample', fields, '', 'create-interop-000003');
  assert.equal(legacyReplay.ok, false);
  assert.equal(legacyReplay.code, 'CONFLICT');
  assert.equal(w.revision(), revision);
  assert.equal(w.state().samples.length, 0);
  // 新版仍按原号读到封存终态
  const terminal = await w.run(buyer, 'getCreateRequestResult', 'create-interop-000003', w.scopeOf(buyer));
  assert.equal(terminal.status, 'rejectedFinal');
});

test('a legacy record written by the original handler replays through the new handler', async () => {
  const w = await seeded();
  const seed = await w.run(buyer, 'saveSample', fields, '', 'create-interop-000004', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const legacyCreate = await w.callLegacy(buyer, 'saveSample', { ...fields, typeId: seed.typeId }, '', 'create-interop-000005');
  assert.equal(legacyCreate.ok, true, legacyCreate.message);
  assert.deepEqual(Object.keys(w.payload().createRequests[`${w.scopeOf(buyer).memberId}:create-interop-000005`]).sort(), ['digest', 'id']);
  const replay = await w.run(buyer, 'saveSample', { ...fields, typeId: seed.typeId }, '', 'create-interop-000005', { intent: 'useExisting', scope: w.scopeOf(buyer) });
  assert.equal(replay.status, 'committed');
  assert.equal(replay.id, legacyCreate.data.id);
  assert.equal(w.state().samples.length, 2);
});

test('rolling back to the original handler reopens implicit duplicate creation — a documented limit, not a guarantee', async () => {
  const w = await seeded();
  const created = await w.run(buyer, 'saveSample', fields, '', 'create-interop-000006', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const revision = w.revision();
  // 原版 handler 不认新版的旧入口开关，也没有停写闸门：回滚后空 typeId 仍会新建同名档案
  const duplicated = await w.callLegacy(buyer, 'saveSample', { ...fields, trackingNo: 'LEGACY-DUP' }, '', 'create-interop-000007');
  assert.equal(duplicated.ok, true, duplicated.message);
  assert.equal(duplicated.data.typeId !== created.typeId, true);
  assert.equal(w.state().types.filter((type) => type.name === fields.name).length, 2);
  assert.ok(w.revision() > revision);
});

test('the original handler writes nothing when its document is gone — the data-layer stop-write precondition', async () => {
  const w = await seeded();
  await w.run(buyer, 'saveSample', fields, '', 'create-interop-000009', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const revision = w.revision();
  let commits = 0;
  // 数据搬到另一个集合／文档名之后，原版 handler 读到的就是「没有文档」：本地实测它的返回与写入
  const moved = legacy.createHandler({
    read: async () => null,
    commit: async () => { commits += 1; return true; },
  });
  const calls = [[admin, []], [buyer, [fields, '', 'create-interop-000008']]];
  for (const [openId, args] of calls) {
    const result = await moved({ action: 'saveSample', args }, { OPENID: openId, APPID: legacy.APP_ID, ENV: 'isolated-test-env' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'SETUP');
  }
  assert.equal(commits, 0);
  assert.equal(w.revision(), revision);
  assert.equal(w.state().samples.length, 1);
});

test('a write through the original handler keeps the sample code mapping intact', async () => {
  const w = await seeded();
  const created = await w.run(buyer, 'saveSample', fields, '', 'create-interop-000010', { intent: 'createNew', scope: w.scopeOf(buyer) });
  const code = await w.run(buyer, 'getOrCreateSampleQr', created.id);
  assert.match(code.payload, /^SENCHE:SQ1:[0-9a-f]{32}$/);
  const token = code.payload.slice('SENCHE:SQ1:'.length);
  assert.equal(w.payload().sampleQrTokens[created.id], token);
  // 旧版 handler 每次写入都把整份 payload 重写：顶层扩展字段必须原样保留，否则回滚一次就等于作废全部纸签
  const legacyCreate = await w.callLegacy(buyer, 'saveSample', { ...fields, typeId: created.typeId, trackingNo: 'LEGACY-QR' }, '', 'create-interop-000011');
  assert.equal(legacyCreate.ok, true, legacyCreate.message);
  assert.equal(w.payload().sampleQrTokens[created.id], token);
  // 回滚窗口内旧版解析不认识新码（本轮的已知边界），恢复新版后原纸签照常
  const legacyScan = await w.callLegacy(buyer, 'resolveCode', code.payload);
  assert.equal(legacyScan.ok, true, legacyScan.message);
  assert.equal(legacyScan.data, null);
  assert.deepEqual(await w.run(buyer, 'resolveCode', code.payload), { kind: 'sample', sampleId: created.id });
});
