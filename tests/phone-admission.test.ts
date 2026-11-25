const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { APP_ID, createHandler, emptyWarehouse } = require('../cloudfunctions/sencheWarehouse/handler');
const { phoneLookupKey, revokePhoneConsent } = require('../cloudfunctions/sencheWarehouse/membership');
const owner = 'test-warehouse-admin-00001';
const buyer = 'test-warehouse-buyer-00001';
const other = 'test-warehouse-other-00001';
const secret = 'local-only-phone-admission-test-secret-123';
const approved = '13800000001';
const alternate = '13900000002';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const lookup = (number: string) => phoneLookupKey(number, secret);

function world() {
  const data = emptyWarehouse(owner, '测试负责人');
  let document = { revision: 10, payload: JSON.stringify(data) };
  let exchanges = 0;
  let duringExchange: undefined | (() => void);
  let conflict: undefined | (() => void);
  const patch = (mutate: (state: typeof data) => void) => {
    const state = JSON.parse(document.payload);
    mutate(state);
    document = { revision: document.revision + 1, payload: JSON.stringify(state) };
  };
  const handle = createHandler({
    read: async () => ({ ...document }),
    commit: async (revision: number, payload: string) => {
      const before = conflict;
      conflict = undefined;
      before?.();
      if (document.revision !== revision) return false;
      document = { revision: revision + 1, payload };
      return true;
    },
    phoneSecret: secret,
    getPhoneNumber: async (code: string) => {
      exchanges++;
      duringExchange?.();
      if (!['approved-ticket', 'other-ticket', 'foreign-ticket'].includes(code)) throw new Error('unknown WeChat ticket');
      return { countryCode: code === 'foreign-ticket' ? '65' : '86', purePhoneNumber: code === 'other-ticket' ? alternate : approved };
    },
  });
  return {
    call: (openId: string, action: string, ...args: unknown[]) =>
      handle({ action, args, OPENID: owner, role: 'admin', phoneNumber: approved }, { OPENID: openId, APPID: APP_ID }),
    patch, onExchange: (effect: () => void) => { duringExchange = effect; },
    conflict: (effect: () => void) => { conflict = effect; },
    allow: (number: string = approved) => patch(state => {
      state.people ||= {};
      state.people.phoneAllowlist ||= {};
      state.people.phoneAllowlist[lookup(number)] = { active: true, name: '采购' };
    }),
    revision: () => document.revision, state: () => JSON.parse(document.payload), exchanges: () => exchanges,
  };
}

test('old, unknown and unlisted identities fail closed before reads, writes, QR, media, shipment, admin and export actions', async () => {
  const w = world();
  for (const who of [owner, buyer]) {
    for (const action of ['getSnapshot', 'getSample', 'resolveCode', 'getOrCreateSampleQr', 'getSampleSheet',
      'reserveSamplePhoto', 'finalizeSamplePhoto', 'uploadImage', 'uploadSampleSheet', 'saveSample', 'reviewCreate',
      'deleteSample', 'getCreateRequestResult', 'queryTracking', 'previewSampleExport', 'exportSamplesXlsx',
      'getMembershipAdmin', 'applyMembership', 'recordCameraScan']) {
      assert.equal((await w.call(who, action)).code, 'PHONE_REQUIRED', action);
    }
    assert.deepEqual((await w.call(who, 'joinStatus')).data, { status: 'phoneRequired', phoneVerified: false });
  }
  assert.equal((await w.call(buyer, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal((await w.call(buyer, 'loginPhone', 'foreign-ticket')).code, 'PHONE_AUTH');
  assert.equal((await w.call(buyer, 'loginPhone', approved)).code, 'PHONE_AUTH');
  assert.equal(w.revision(), 10);
  assert.equal(w.state().state.users.length, 1);
});

test('an allowlisted WeChat phone provisions only a buyer, verifies across CAS retries once, persists without plaintext and respects account binding', async () => {
  const w = world(); w.allow(); w.allow(alternate);
  w.conflict(() => w.patch(state => { state.concurrentWrite = true; }));
  assert.deepEqual(await w.call(buyer, 'loginPhone', 'approved-ticket', { role: 'admin' }), { ok: true, data: { phoneVerified: true } });
  assert.equal(w.exchanges(), 1);
  assert.equal(w.state().concurrentWrite, true);
  assert.equal((await w.call(buyer, 'getSnapshot')).data.user.role, 'buyer');
  const before = w.revision();
  assert.deepEqual((await w.call(buyer, 'joinStatus')).data, { status: 'active', phoneVerified: true });
  assert.equal((await w.call(buyer, 'loginPhone', 'approved-ticket')).ok, true);
  assert.equal((await w.call(other, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal((await w.call(buyer, 'loginPhone', 'other-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal(w.revision(), before);
  assert.equal(w.state().state.users.length, 2);
  assert.doesNotMatch(JSON.stringify(w.state()), /13800000001|13900000002|approved-ticket/);
  w.patch(data => { data.members[hash(other)] = data.members[hash(buyer)]; });
  assert.equal((await w.call(other, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await w.call(other, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal((await w.call(buyer, 'getSnapshot')).ok, true);
});

test('legacy phone proof must be renewed by the mapped WeChat account; revocation, restoration and member suspension apply to existing sessions', async () => {
  const w = world(); w.allow();
  w.patch(data => { data.people.phones = { admin: lookup(approved) }; });
  assert.equal((await w.call(owner, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).ok, true);
  assert.equal((await w.call(owner, 'getSnapshot')).data.user.id, 'admin');
  w.patch(data => {
    data.people.phoneAllowlist[lookup(approved)].active = false;
    revokePhoneConsent(data, 'admin');
    data.members[hash(other)] = 'admin';
  });
  for (const action of ['getSnapshot', 'deleteSample', 'resolveCode', 'getMembershipAdmin', 'exportSamplesXlsx']) {
    assert.equal((await w.call(owner, action)).code, 'PHONE_NOT_ALLOWED', action);
  }
  assert.deepEqual((await w.call(owner, 'joinStatus')).data, { status: 'notAllowed', phoneVerified: false });
  w.allow();
  assert.equal((await w.call(owner, 'getSnapshot')).code, 'PHONE_REQUIRED');
  assert.equal((await w.call(other, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).ok, true);
  assert.equal((await w.call(owner, 'getSnapshot')).data.user.role, 'admin');
  w.patch(data => { data.state.users[0].active = false; });
  const calls = w.exchanges();
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).code, 'MEMBERSHIP');
  assert.equal(w.exchanges(), calls);
  assert.equal((await w.call(owner, 'getSnapshot')).code, 'MEMBERSHIP');
});

test('revocation winning a simultaneous first-login commit prevents member creation and activity', async () => {
  const w = world(); w.allow();
  w.conflict(() => w.patch(data => { data.people.phoneAllowlist[lookup(approved)].active = false; }));
  assert.equal((await w.call(buyer, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal(w.exchanges(), 1);
  assert.equal(w.state().state.users.length, 1);
  assert.equal(w.state().state.logs.length, 0);
});

test('a preseeded administrator number requires its existing member and cannot be claimed as a new buyer', async () => {
  const w = world(); w.allow();
  w.patch(data => { data.people.phoneAllowlist[lookup(approved)].memberId = 'admin'; });
  const before = w.revision();
  assert.equal((await w.call(other, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal(w.revision(), before);
  assert.equal(w.state().state.users.length, 1);
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).ok, true);
  assert.equal((await w.call(owner, 'getSnapshot')).data.user.id, 'admin');
});


test('a previously granted user cannot reuse the pre-exchange snapshot if the whitelist is revoked while WeChat resolves a code', async () => {
  const w = world(); w.allow();
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).ok, true);
  w.onExchange(() => w.patch(data => { data.people.phoneAllowlist[lookup(approved)].active = false; }));
  assert.equal((await w.call(owner, 'loginPhone', 'approved-ticket')).code, 'PHONE_NOT_ALLOWED');
  assert.equal(w.state().state.logs.length, 1);
});
