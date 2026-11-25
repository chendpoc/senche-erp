// Offline only: exercises the real handler with an in-memory document.
const path = require('node:path');
const { createHandler, APP_ID } = require(path.resolve(process.argv[2] || 'cloudfunctions/sencheWarehouse/handler.js'));
const ADMIN = 'offline-demo-admin-0000000000';
const BUYER = 'offline-demo-buyer-0000000000';
const { admitFixtureMembers, admittedFixtureDocument } = require('./demo/phone-fixture.cts');
let document = admittedFixtureDocument(ADMIN);
const handle = createHandler({
  allowLegacyEnrollment: true,
  env: {},
  read: async () => structuredClone(document),
  commit: async (revision, payload) => {
    if (document.revision !== revision) return false;
    document = { revision: revision + 1, payload: admitFixtureMembers(payload) };
    return true;
  },
});
async function call(identity, action, ...args) {
  const response = await handle({ action, args }, { APPID: APP_ID, OPENID: identity, ENV: 'offline-test-env' });
  if (!response.ok) throw Object.assign(new Error(response.message), { code: response.code, action });
  return response.data;
}
function measure() {
  const data = JSON.parse(document.payload);
  return {
    samples: data.state.samples.length,
    units: data.state.units.length,
    logs: data.state.logs.length,
    receiptCommands: Object.keys(data.state.commands).length,
    bytes: Buffer.byteLength(document.payload, 'utf8'),
    sectionBytes: Object.fromEntries(['samples', 'units', 'logs', 'commands', 'receipts'].map(key =>
      [key, Buffer.byteLength(JSON.stringify(data.state[key]), 'utf8')])),
  };
}
(async () => {
  await call(ADMIN, 'getSnapshot');
  await call(ADMIN, 'addUser', { name: '演示采购', role: 'buyer', openId: BUYER });
  const { workspace: scope } = await call(BUYER, 'getSnapshot');
  const checkpoints = [];
  let stopped;
  for (let index = 1; index <= 200; index += 1) {
    try {
      const sample = await call(BUYER, 'saveSample', {
        name: `离线容量样品${index}`, category: ['家居生活', '杯壶器皿'], spec: '350 mL',
        supplier: '模拟供方', quantity: 5, carrier: '模拟快递',
        trackingNo: `OFFLINE-${index}`, images: [],
      }, '', `offline-create-request-${index}`, { intent: 'createNew', scope });
      await call(BUYER, 'shipSample', sample.id);
      await call(ADMIN, 'receiveSamples', [{ id: sample.id, quantity: 2, shelfId: 'shelf-a', note: '本次到两件，其余在途' }], `offline-receipt-first-${index}`);
      await call(ADMIN, 'receiveSamples', [{ id: sample.id, quantity: 3, shelfId: 'shelf-a' }], `offline-receipt-second-${index}`);
      if ([8, 12, 24, 48, 72, 96, 120, 160, 200].includes(index)) checkpoints.push(measure());
    } catch (error) {
      if (error.code !== 'CAPACITY') throw error;
      stopped = { code: error.code, action: error.action, attemptingSample: index, ...measure() };
      break;
    }
  }
  process.stdout.write(JSON.stringify({ offline: true, limitBytes: 384 * 1024,
    scenario: '5 units per sample; two receipts (2+3); no images, arrivals, disposal or additional notes',
    checkpoints, stopped }, null, 2) + '\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
