// Synthetic authorization for the in-memory business-command replays only.
// The seed builder removes this material before exposing any importable payload.
const { createHash } = require('node:crypto');
const { emptyWarehouse } = require('../../cloudfunctions/sencheWarehouse/handler');

type FixtureState = {
  members: Record<string, string>;
  state: { users: { id: string; role: string }[] };
  people?: {
    phones?: Record<string, string>;
    phoneIdentities?: Record<string, { identity: string; verified: boolean }>;
    phoneAllowlist?: Record<string, { active: boolean; role?: string }>;
  };
};

function admitFixtureMembers(payload: string): string {
  const data = JSON.parse(payload) as FixtureState;
  const people = data.people ||= {};
  const phones = people.phones ||= {};
  const identities = people.phoneIdentities ||= {};
  const allowlist = people.phoneAllowlist ||= {};
  for (const [identity, id] of Object.entries(data.members)) {
    const key = createHash('sha256').update('offline-phone-fixture/' + identity).digest('hex');
    phones[id] = key;
    identities[id] = { identity, verified: true };
    allowlist[key] = { active: true, role: data.state.users.find(member => member.id === id)?.role === 'internalBuyer' ? 'internalBuyer' : 'buyer' };
  }
  return JSON.stringify(data);
}

function admittedFixtureDocument(openId: string, name = '仓库管理员') {
  return { revision: 0, payload: admitFixtureMembers(JSON.stringify(emptyWarehouse(openId, name))) };
}

module.exports = { admitFixtureMembers, admittedFixtureDocument };
