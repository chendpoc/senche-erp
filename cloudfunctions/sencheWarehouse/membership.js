const { maskPhoneDigits } = require('@senche/utils/phone');
const { errorCode } = require('@senche/constants');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { assert, log, canTakeDuty } = require('./warehouse');

const digest = value => createHash('sha256').update(value).digest('hex');
const readActions = new Set(['joinStatus', 'getMembershipAdmin']);
const writeActions = new Set([
  'createInvite', 'revokeInvite', 'applyMembership', 'reviewMembership',
  'setMemberActive', 'assignMemberDuty', 'loginPhone',
]);
const deniedPhone = () => ({ ok: false, code: errorCode.phoneNotAllowed, message: '此手机号暂不能进入仓库，请联系管理员核对手机号白名单' });

function phoneNumberFields(number, secret) {
  assert(typeof secret === 'string' && secret.length >= 32, '手机号验证尚未配置');
  const digits = typeof number === 'string' && number.length <= 32
    ? number.replace(/[\s-]/g, '').replace(/^(?:\+86|0086)/, '') : '';
  assert(/^1[3-9]\d{9}$/.test(digits), '目前仅支持中国大陆手机号');
  return {
    phoneHmac: createHmac('sha256', secret).update('+86' + digits).digest('hex'),
    phoneMasked: maskPhoneDigits(digits),
  };
}

function phoneLookupKey(number, secret) { return phoneNumberFields(number, secret).phoneHmac; }

async function verifiedPhoneKey({ code, secret, getPhoneNumber }) {
  assert(typeof code === 'string' && code.length > 0 && code.length <= 1024, '请重新授权微信手机号');
  assert(typeof secret === 'string' && secret.length >= 32 && getPhoneNumber, '手机号验证尚未配置');
  const info = await getPhoneNumber(code);
  assert(info && String(info.countryCode) === '86', '目前仅支持中国大陆手机号');
  return phoneLookupKey(info.purePhoneNumber, secret);
}

function phoneAdmission(data, identity, member) {
  const memberId = data.members[identity];
  if ((memberId && !member) || (member && (member.id !== memberId || member.active !== true))) {
    return { ok: false, code: errorCode.membership, message: '仓库成员已停用，请联系管理员' };
  }
  const key = member && data.people?.phones?.[member.id];
  if (!key || typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
    return { ok: false, code: errorCode.phoneRequired, message: '请先授权微信手机号登录' };
  }
  const entry = data.people.phoneAllowlist?.[key];
  if (entry?.active !== true || (entry.memberId && entry.memberId !== member.id)) return deniedPhone();
  const proof = data.people.phoneIdentities?.[member.id];
  if (proof?.identity !== identity || proof.verified !== true ||
      (member.role === 'internalBuyer' && entry.role !== 'internalBuyer')) {
    return { ok: false, code: errorCode.phoneRequired, message: '请先授权微信手机号登录' };
  }
  return null;
}

function peopleRecord(data) {
  data.people ||= {};
  data.people.invites ||= [];
  data.people.applications ||= [];
  data.people.phones ||= {};
  return data.people;
}

function admitPhone(data, identity, member, key) {
  const people = peopleRecord(data);
  const entry = people.phoneAllowlist?.[key];
  if (entry?.active !== true || (entry.memberId && entry.memberId !== member?.id)) return deniedPhone();
  if (Object.entries(people.phones).some(([id, hash]) => id !== member?.id && hash === key)) return deniedPhone();
  if (member) {
    const boundKey = people.phones[member.id];
    const proof = people.phoneIdentities?.[member.id];
    if ((boundKey && boundKey !== key) || (proof && proof.identity !== identity)) return deniedPhone();
  }
  const application = people.applications.find(item => item.identity === identity && item.status === 'pending');
  if (!member) {
    const sequence = ++data.state.sequence;
    member = { id: 'user-' + sequence, role: entry.role === 'internalBuyer' ? 'internalBuyer' : 'buyer', name: entry.name || application?.name || '买手 ' + sequence, active: true };
    data.state.users.push(member);
    data.members[identity] = member.id;
    if (application) application.status = 'approved';
  }
  if (member.role !== 'admin') member.role = entry.role === 'internalBuyer' ? 'internalBuyer' : 'buyer';
  people.phones[member.id] = key;
  people.phoneIdentities ||= {};
  people.phoneIdentities[member.id] = { identity, verified: true };
  data.state.userId = member.id;
  log(data.state, null, '手机号授权登录', member.id);
  return { ok: true, data: { phoneVerified: true } };
}

function revokePhoneConsent(data, memberId) {
  const proof = data.people?.phoneIdentities?.[memberId];
  if (proof) proof.verified = false;
}

function membershipAction(data, action, args, identity, member) {
  const state = data.state;
  const { invites, applications } = peopleRecord(data);
  const mine = applications.find(item => item.identity === identity);
  const viewApplication = ({ id, name, status, createdAt, reason }) => ({ id, name, status, createdAt, reason });
  const audit = (action, detail) => log(state, null, action, detail);

  if (action === 'applyMembership') {
    assert(!member, '该微信已登记，请联系管理员');
    if (mine?.status === 'pending') return viewApplication(mine);
    const [token, rawName] = args;
    assert(typeof token === 'string' && /^[a-f0-9]{32}$/.test(token), '邀请码无效或已到期');
    const invite = invites.find(item => item.hash === digest(token));
    assert(invite && !invite.revoked && invite.expires > Date.now(), '邀请码无效或已到期');
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    assert(name && name.length <= 32, '请输入 1–32 字的姓名');
    const application = { id: randomBytes(12).toString('hex'), identity, name, status: 'pending', createdAt: new Date().toISOString() };
    if (mine) applications.splice(applications.indexOf(mine), 1, application);
    else applications.push(application);
    return viewApplication(application);
  }

  assert(member?.role === 'admin', '仅管理员可操作');
  if (action === 'getMembershipAdmin') {
    const duties = [];
    for (const sample of state.samples) {
      if (sample.handoverPending) duties.push({ kind: 'sample', id: sample.id, title: sample.name, ownerId: sample.ownerId, receiverIds: state.users.filter(u => canTakeDuty(u, sample)).map(u => u.id) });
    }
    for (const exception of state.exceptions) {
      if (exception.status === 'open' && exception.handoverPending) {
        duties.push({ kind: 'exception', id: exception.id, title: exception.note, ownerId: exception.assigneeId, receiverIds: state.users.filter(u => canTakeDuty(u, state.samples.find(v => v.id === exception.sampleId))).map(u => u.id) });
      }
    }
    return {
      users: state.users.map(({ id, name, role, active }) => ({ id, name, role, active })),
      applications: applications.filter(item => item.status === 'pending').map(viewApplication),
      invites: invites.map(({ id, expires, revoked }) => ({ id, expires, revoked })),
      duties,
      currentId: member.id,
    };
  }
  if (action === 'createInvite') {
    const token = randomBytes(16).toString('hex');
    const id = randomBytes(6).toString('hex');
    const expires = Date.now() + 24 * 60 * 60 * 1000;
    invites.push({ id, expires, hash: digest(token), revoked: false });
    audit('创建邀请', id);
    return { id, token, expires };
  }
  if (action === 'revokeInvite') {
    const invite = invites.find(item => item.id === args[0]);
    assert(invite, '邀请码不存在');
    if (!invite.revoked) {
      invite.revoked = true;
      audit('撤销邀请', invite.id);
    }
    return { success: true };
  }
  if (action === 'reviewMembership') {
    const [id, decision, value] = args;
    const application = applications.find(item => item.id === id && item.status === 'pending');
    assert(application && !data.members[application.identity], '申请已处理，请刷新');
    if (decision === 'reject') {
      const reason = typeof value === 'string' ? value.trim() : '';
      assert(reason && reason.length <= 200, '请输入 1–200 字的关闭原因');
      Object.assign(application, { status: 'rejected', reason });
      audit('关闭加入申请', id);
    } else {
      assert(decision === 'approve' && ['buyer', 'internalBuyer', 'admin'].includes(value), '请选择有效岗位');
      state.sequence += 1;
      const userId = 'user-' + state.sequence;
      state.users.push({ id: userId, name: application.name, role: value, active: true });
      data.members[application.identity] = userId;
      application.status = 'approved';
      audit('启用成员', userId);
    }
    return { success: true };
  }
  if (action === 'setMemberActive') {
    const [id, active, role] = args;
    const user = state.users.find(item => item.id === id);
    assert(user && user.id !== member.id && typeof active === 'boolean' && user.active !== active, '请选择可变更的成员');
    for (const [key, grant] of Object.entries(data.webAccess || {})) {
      if ((grant.kind === 'demo' ? grant.actorId : data.members[grant.identity]) === id) delete data.webAccess[key];
    }
    delete user.sampleExport;
    if (active) {
      assert(['buyer', 'internalBuyer', 'admin'].includes(role), '请选择恢复后的岗位');
      user.role = role;
      delete user.sensitiveView;
    } else {
      for (const sample of state.samples) {
        if (sample.ownerId === id) sample.handoverPending = true;
      }
      for (const exception of state.exceptions) {
        if (exception.status === 'open' && exception.assigneeId === id) exception.handoverPending = true;
      }
    }
    user.active = active;
    audit(active ? '恢复成员' : '停用成员', id);
    return { success: true };
  }
  assert(action === 'assignMemberDuty', '不支持此人员操作');
  const [kind, id, destination] = args;
  assert(state.users.some(item => item.id === destination && item.active), '请选择启用的接手人');
  const sample = kind === 'sample' ? state.samples.find(item => item.id === id) : null;
  const exception = kind === 'exception' ? state.exceptions.find(item => item.id === id && item.status === 'open') : null;
  const duty = sample || exception;
  assert(duty?.handoverPending, '事项已处理，请刷新');
  assert(canTakeDuty(state.users.find(u => u.id === destination), sample || state.samples.find(v => v.id === exception.sampleId)), '接手人无权查看待交接事项');
  const field = sample ? 'ownerId' : 'assigneeId';
  const previous = duty[field];
  duty[field] = destination;
  delete duty.handoverPending;
  audit('指派待交接事项', kind + '/' + id + ' ' + previous + ' → ' + destination);
  return { success: true };
}

module.exports = { membershipAction, readActions, writeActions, verifiedPhoneKey, phoneLookupKey, phoneNumberFields, phoneAdmission, admitPhone, revokePhoneConsent };
