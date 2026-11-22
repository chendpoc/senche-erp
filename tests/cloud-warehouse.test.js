const test = require('node:test');
const assert = require('node:assert/strict');
const { createHandler, configuredTarget, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler');
const admin = 'openid-admin-0000000000000000';
const buyer = 'openid-buyer-0000000000000000';
const unknown = 'openid-unknown-00000000000000';
const fields = { name: '测试杯', category: ['家居生活', '杯壶器皿'], supplier: '厂家', quantity: 2, carrier: '顺丰速运', trackingNo: 'CLOUD-TEST', images: [] };

function harness() {
  let doc = { revision: 0, bootstrapOpenId: admin };
  const handler = createHandler({
    read: async () => structuredClone(doc),
    commit: async (revision, payload) => {
      if (doc.revision !== revision) return false;
      doc = { revision: revision + 1, payload };
      return true;
    },
  });
  const raw = (openId, action, args, appId = APP_ID) => handler({ action, args, role: 'admin', OPENID: admin }, { OPENID: openId, APPID: appId, ENV: 'isolated-test-env' });
  async function run(openId, action, ...args) {
    const result = await raw(openId, action, args);
    assert.equal(result.ok, true, result.message);
    return result.data;
  }
  return { raw, run, doc: () => doc };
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
  const sample = await h.run(buyer, 'saveSample', fields, '', 'create-cloud-test-01');
  await h.run(buyer, 'shipSample', sample.id);
  const entries = [{ id: sample.id, quantity: 2, shelfId: 'shelf-a' }];
  assert.equal((await h.raw(buyer, 'receiveSamples', [entries, 'bad'])).code, 'REJECTED');
  await h.run(admin, 'receiveSamples', entries, 'valid-receipt');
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
    h.run(admin, 'saveSample', fields, '', 'create-concurrent-a'),
    h.run(admin, 'saveSample', { ...fields, name: '第二件' }, '', 'create-concurrent-b'),
  ]);
  assert.notEqual(results[0].id, results[1].id);
  const replay = await h.run(admin, 'saveSample', fields, '', 'create-concurrent-a');
  assert.equal(replay.id, results[0].id);
  assert.equal((await h.run(admin, 'getSnapshot')).samples.length, 2);
  assert.equal((await h.raw(admin, 'saveSample', [{ ...fields, name: '修改输入' }, '', 'create-concurrent-a'])).code, 'CONFLICT');
});
