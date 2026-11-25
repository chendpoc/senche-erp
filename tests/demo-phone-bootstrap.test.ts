import test from 'node:test';
import assert from 'node:assert/strict';
import { planBootstrap } from '../scripts/demo-phone-bootstrap.mts';

const makeDoc = () => ({ _id: 'demo-20261123', revision: 3, payload: JSON.stringify({
  members: { ['a'.repeat(64)]: 'admin' },
  state: { users: [{ id: 'admin', role: 'admin', active: true }], logs: [], logSequence: 3 },
}) });
const phone = ['139', '0000', '0021'].join('');
const secret = 'fixture-only-not-for-deployment-'.repeat(2);

test('first IAM number is reserved to the existing admin, independently auditable and retry-safe', () => {
  const doc = makeDoc();
  const next = planBootstrap(doc, 'admin', phone, secret)!;
  const payload = JSON.parse(next.payload);
  const [key] = Object.keys(payload.people.phoneAllowlist);
  assert.equal(payload.people.phoneAllowlist[key].memberId, 'admin');
  assert.equal(payload.state.logs[0].actorId, 'cloud-operations');
  assert.ok(!next.payload.includes(phone));
  assert.equal(planBootstrap({ ...doc, ...next }, 'admin', phone, secret), null);
  assert.throws(() => planBootstrap({ ...doc, ...next }, 'admin', phone.slice(0, -1) + '8', secret));
  payload.people.phoneAllowlist[key].active = false;
  const recovery = planBootstrap({ ...doc, payload: JSON.stringify(payload) }, 'admin', phone, secret)!;
  assert.equal(JSON.parse(recovery.payload).people.phoneAllowlist[key].active, true);
});

test('wrong target, missing administrator and existing bindings cannot seed a reservation', () => {
  const doc = makeDoc();
  assert.throws(() => planBootstrap({ ...doc, _id: 'main' }, 'admin', phone, secret));
  assert.throws(() => planBootstrap(doc, 'other', phone, secret));
  const payload = JSON.parse(doc.payload);
  payload.people = { phones: { admin: 'old-key' } };
  assert.throws(() => planBootstrap({ ...doc, payload: JSON.stringify(payload) }, 'admin', phone, secret));
});

test('a new warehouse is initialized by IAM only for the already designated WX admin', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { APP_ID, createHandler } = require('../cloudfunctions/sencheWarehouse/handler.js');
  const bootstrapOpenId = 'fixture-initial-admin-identity';
  const doc = { _id: 'demo-20261123', revision: 0, bootstrapOpenId };
  assert.throws(() => planBootstrap({ ...doc, bootstrapOpenId: '' }, 'admin', phone, secret));
  assert.throws(() => planBootstrap(doc, 'other', phone, secret));
  const seeded = planBootstrap(doc, 'admin', phone, secret)!;
  assert.equal(seeded.revision, 1);
  assert.ok(!seeded.payload.includes(bootstrapOpenId));
  let current = { ...seeded };
  const handler = createHandler({ read: async () => current,
    commit: async (revision: number, payload: string) => {
      if (revision !== current.revision) return false;
      current = { revision: revision + 1, payload };
      return true;
    },
    getPhoneNumber: async () => ({ countryCode: '86', purePhoneNumber: phone }), phoneSecret: secret,
  });
  const call = (action: string, OPENID = bootstrapOpenId) => handler({ action, args: ['fixture-code'] }, { OPENID, APPID: APP_ID });
  assert.equal((await call('getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await call('loginPhone', 'fixture-unrelated-wx-identity')).code, 'PHONE_NOT_ALLOWED');
  assert.equal((await call('loginPhone')).ok, true);
  assert.equal((await call('getSnapshot')).data.user.role, 'admin');
});
