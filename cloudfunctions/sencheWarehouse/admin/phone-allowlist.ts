const { maskPhoneDigits } = require('@senche/utils/phone');
const { formatBeijingDateTime } = require('@senche/utils/date-time');
const { randomBytes } = require('node:crypto');
const { phoneLookupKey, revokePhoneConsent } = require('../membership');

type PhoneEntry = {
  role?: 'buyer' | 'internalBuyer';
  id: string;
  name: string;
  maskedPhone: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
};
type PhoneActor = { id: string; name: string };
type PhoneWarehouse = {
  members: Record<string, string>;
  people?: {
    phoneAllowlist?: Record<string, PhoneEntry>;
    phones?: Record<string, string>;
    phoneIdentities?: Record<string, { identity: string; verified: boolean }>;
  };
  webAccess?: Record<string, { identity: string }>;
  state: { logSequence: number; logs: Record<string, unknown>[] };
};

function publicEntry({ role = 'buyer', id, name, maskedPhone, active, createdAt, updatedAt }: PhoneEntry) {
  return { id, role, name, maskedPhone, active, createdAt, updatedAt };
}

function listPhoneAllowlist(data: PhoneWarehouse) {
  return Object.values(data.people?.phoneAllowlist || {}).map(publicEntry)
    .sort((left, right) => Number(right.active) - Number(left.active) || right.updatedAt.localeCompare(left.updatedAt) ||
      left.id.localeCompare(right.id));
}

function auditChange(data: PhoneWarehouse, entry: PhoneEntry, actor: PhoneActor, action: string) {
  const state = data.state;
  state.logs.unshift({
    id: 'log-' + ++state.logSequence, actorId: actor.id, actor: actor.name, actorRole: 'admin',
    action, objectKind: 'phoneAllowlist', objectId: entry.id, objectName: entry.maskedPhone,
    detail: entry.maskedPhone,
    time: formatBeijingDateTime(entry.updatedAt),
  });
}

function grantPhoneAccess(data: PhoneWarehouse, phone: unknown, secret: string, actor: PhoneActor, rawName: unknown = '', role: unknown = 'buyer') {
  // Only the lookup key and a masked display value survive the request.
  const key: string = phoneLookupKey(phone, secret);
  if (typeof phone !== 'string' || typeof rawName !== 'string') throw new Error('请输入有效的手机号和姓名');
  if (role !== 'buyer' && role !== 'internalBuyer') throw new Error('请选择有效买手岗位');
  const name = rawName.trim();
  if (name.length > 32 || /[\u0000-\u001f\u007f]|1[3-9]\d{9}/.test(name)) throw new Error('姓名最多 32 字，请勿填写手机号');
  const people = data.people ||= {};
  const list = people.phoneAllowlist ||= {};
  const previous = list[key];
  if (previous?.active === true) return { entry: publicEntry(previous), changed: false };
  const now = new Date().toISOString();
  const entry: PhoneEntry = previous || {
    id: randomBytes(12).toString('hex'), name, active: false,
    maskedPhone: maskPhoneDigits(phone), createdAt: now, updatedAt: now,
  };
  entry.role = role;
  entry.active = true;
  entry.updatedAt = now;
  if (name) entry.name = name;
  list[key] = entry;
  auditChange(data, entry, actor, previous ? '恢复手机号准入' : '添加手机号准入');
  return { entry: publicEntry(entry), changed: true };
}

function revokePhoneAccess(data: PhoneWarehouse, id: unknown, actor: PhoneActor) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) throw new Error('请选择白名单中的号码');
  const people = data.people;
  const row = Object.entries(people?.phoneAllowlist || {}).find(([, entry]) => entry.id === id);
  if (!row || !people) throw new Error('未找到该白名单记录，请刷新');
  const [key, entry] = row;
  if (!entry.active) return { entry: publicEntry(entry), changed: false };
  entry.active = false;
  entry.updatedAt = new Date().toISOString();
  for (const [userId, binding] of Object.entries(people.phones || {})) {
    if (binding !== key) continue;
    revokePhoneConsent(data, userId);
    // After reactivation an old web cookie or unused login code must stay revoked.
    for (const [token, grant] of Object.entries(data.webAccess || {})) {
      if (data.members[grant.identity] === userId) delete data.webAccess![token];
    }
  }
  auditChange(data, entry, actor, '撤销手机号准入');
  return { entry: publicEntry(entry), changed: true };
}

module.exports = { listPhoneAllowlist, grantPhoneAccess, revokePhoneAccess };
