const { test } = require('node:test');
const assert = require('node:assert/strict');
const { listPhoneAllowlist, grantPhoneAccess, revokePhoneAccess } = require('../cloudfunctions/sencheWarehouse/admin/phone-allowlist.ts');
const { phoneLookupKey, phoneAdmission } = require('../cloudfunctions/sencheWarehouse/membership');
const adminSecret = 'synthetic-allowlist-secret-at-least-32-characters';
const adminActor = { id: 'operator-id', name: '验收管理员' };
const cell = '13800001234';
const newDoc = () => ({
  state: { logs: [] as Record<string, unknown>[], logSequence: 0, userId: 'buyer-a' }, members: { one: 'u1', two: 'u2' },
  people: { phones: {} as Record<string, string>, phoneIdentities: {} as Record<string, { identity: string; verified: boolean }> },
  webAccess: {} as Record<string, { identity: string }>,
});

test('phone grants are masked, idempotent, and audited without raw numbers or credentials', () => {
  const doc = newDoc();
  assert.deepEqual(listPhoneAllowlist(doc), []);
  const grant = grantPhoneAccess(doc, cell, adminSecret, adminActor, '测试买手');
  assert.equal(grant.changed, true);
  assert.match(grant.entry.id, /^[0-9a-f]{24}$/);
  assert.equal(grant.entry.maskedPhone, '138****1234');
  assert.deepEqual(listPhoneAllowlist(doc), [grant.entry]);
  const key = phoneLookupKey(cell, adminSecret);
  assert.ok(!JSON.stringify([grant, listPhoneAllowlist(doc), doc.state.logs]).includes(key));
  assert.ok(!JSON.stringify(doc).includes(cell));
  assert.equal(doc.state.logs[0].actorId, adminActor.id);
  assert.equal(doc.state.logs[0].objectId, grant.entry.id);
  assert.equal(doc.state.userId, 'buyer-a');
  assert.equal(grantPhoneAccess(doc, cell, adminSecret, adminActor).changed, false);
  assert.equal(doc.state.logSequence, 1);
});

test('revocation clears renewed consent and grant sessions while preserving the bound WeChat account', () => {
  const doc = newDoc();
  const entry = grantPhoneAccess(doc, cell, adminSecret, adminActor).entry;
  const key = phoneLookupKey(cell, adminSecret);
  const member = { id: 'u1', role: 'admin', active: true };
  doc.people.phones.u1 = key;
  doc.people.phoneIdentities.u1 = { identity: 'one', verified: true };
  doc.webAccess = { sessionA: { identity: 'one' }, codeA: { identity: 'one' }, sessionB: { identity: 'two' } };
  assert.equal(phoneAdmission(doc, 'one', member), null);
  const revoked = revokePhoneAccess(doc, entry.id, adminActor);
  assert.equal(revoked.changed, true);
  assert.equal(revoked.entry.active, false);
  assert.equal(phoneAdmission(doc, 'one', member).code, 'PHONE_NOT_ALLOWED');
  assert.deepEqual(doc.webAccess, { sessionB: { identity: 'two' } });
  assert.deepEqual(doc.people.phoneIdentities.u1, { identity: 'one', verified: false });
  assert.equal(doc.people.phones.u1, key);
  assert.equal(revokePhoneAccess(doc, entry.id, adminActor).changed, false);
  const renewed = grantPhoneAccess(doc, cell, adminSecret, adminActor);
  assert.equal(renewed.entry.id, revoked.entry.id);
  assert.equal(phoneAdmission(doc, 'one', member).code, 'PHONE_REQUIRED');
  assert.equal(doc.state.logSequence, 3);
});

test('invalid phone, name or record ID cannot update the warehouse', () => {
  const doc = newDoc();
  const before = JSON.stringify(doc);
  for (const invalid of [cell + '0', 13800001234, '', 'abc']) {
    assert.throws(() => grantPhoneAccess(doc, invalid, adminSecret, adminActor));
  }
  for (const invalid of [cell, {}, '\u0008', '长'.repeat(33)]) {
    assert.throws(() => grantPhoneAccess(doc, cell, adminSecret, adminActor, invalid));
  }
  assert.throws(() => grantPhoneAccess(doc, cell, 'missing', adminActor));
  assert.throws(() => revokePhoneAccess(doc, '__proto__', adminActor));
  assert.throws(() => revokePhoneAccess(doc, '0'.repeat(24), adminActor));
  assert.equal(JSON.stringify(doc), before);
});

test('an internal-buyer grant takes effect only after fresh verified binding', () => {
  const { admitPhone } = require('../cloudfunctions/sencheWarehouse/membership');
  const { emptyWarehouse } = require('../cloudfunctions/sencheWarehouse/handler');
  const doc = emptyWarehouse('test-admin-identity-00000001', '管理员');
  const identity = 'f'.repeat(64);
  const key = phoneLookupKey(cell, adminSecret);
  grantPhoneAccess(doc, cell, adminSecret, adminActor, '采购', 'buyer');
  assert.equal(admitPhone(doc, identity, null, key).ok, true);
  const member = doc.state.users.find((user: { id: string }) => user.id === doc.members[identity]);
  assert.equal(member.role, 'buyer');
  const existing = grantPhoneAccess(doc, cell, adminSecret, adminActor, '采购', 'internalBuyer');
  assert.equal(existing.changed, false);
  assert.equal(member.role, 'buyer');
  revokePhoneAccess(doc, existing.entry.id, adminActor);
  grantPhoneAccess(doc, cell, adminSecret, adminActor, '采购', 'internalBuyer');
  assert.ok(phoneAdmission(doc, identity, member));
  assert.equal(member.role, 'buyer');
  assert.equal(admitPhone(doc, identity, member, key).ok, true);
  assert.equal(member.role, 'internalBuyer');
  assert.equal(phoneAdmission(doc, identity, member), null);
  delete doc.people.phoneAllowlist[key].role;
  assert.equal(phoneAdmission(doc, identity, member)?.code, 'PHONE_REQUIRED');
  assert.equal(admitPhone(doc, identity, member, key).ok, true);
  assert.equal(member.role, 'buyer');
  member.role = 'admin';
  assert.equal(admitPhone(doc, identity, member, key).ok, true);
  assert.equal(member.role, 'admin');
  assert.throws(() => grantPhoneAccess(doc, cell, adminSecret, adminActor, '', 'admin'));
});
