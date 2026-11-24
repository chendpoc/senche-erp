const { createHash, createHmac, randomBytes } = require('node:crypto');
const { assert, log, numberPrefixes } = require('./warehouse');

const digest = value => createHash('sha256').update(value).digest('hex');
const readActions = new Set(['joinStatus', 'getMembershipAdmin']);
const writeActions = new Set([
  'createInvite', 'revokeInvite', 'applyMembership', 'reviewMembership',
  'setMemberActive', 'assignMemberDuty', 'loginPhone', 'setNumberPrefix',
]);
const publicActions = new Set(['joinStatus', 'applyMembership']);

async function verifiedPhoneKey({ code, secret, getPhoneNumber }) {
  assert(typeof code === 'string' && code.length > 0 && code.length <= 1024, '请重新授权微信手机号');
  assert(typeof secret === 'string' && secret.length >= 32 && getPhoneNumber, '手机号验证尚未配置');
  const info = await getPhoneNumber(code);
  assert(info && String(info.countryCode) === '86' && /^1[3-9]\d{9}$/.test(info.purePhoneNumber),
    '目前仅支持中国大陆手机号');
  return createHmac('sha256', secret).update(info.purePhoneNumber).digest('hex');
}

function membershipAction(data, action, args, identity, member, phoneKey) {
  const state = data.state;
  data.people ||= { invites: [], applications: [], phones: {} };
  const { invites, applications, phones } = data.people;
  const mine = applications.find(item => item.identity === identity);
  const viewApplication = ({ id, name, status, createdAt, reason }) => ({ id, name, status, createdAt, reason });
  const audit = (action, detail) => log(state, null, action, detail);

  if (action === 'joinStatus') {
    if (member) return { status: member.active ? 'active' : 'disabled', phoneVerified: Boolean(phones[member.id]) };
    return mine ? viewApplication(mine) : { status: 'unregistered' };
  }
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
  if (action === 'loginPhone') {
    assert(!Object.entries(phones).some(([id, hash]) => id !== member.id && hash === phoneKey), '该手机号不能绑定，请联系管理员');
    assert(!phones[member.id] || phones[member.id] === phoneKey, '授权手机号与已绑定手机号不一致');
    phones[member.id] = phoneKey;
    return { phoneVerified: true };
  }

  assert(member?.role === 'admin', '仅管理员可操作');
  if (action === 'getMembershipAdmin') {
    const duties = [];
    for (const sample of state.samples) {
      if (sample.handoverPending) duties.push({ kind: 'sample', id: sample.id, title: sample.name, ownerId: sample.ownerId });
    }
    for (const exception of state.exceptions) {
      if (exception.status === 'open' && exception.handoverPending) {
        duties.push({ kind: 'exception', id: exception.id, title: exception.note, ownerId: exception.assigneeId });
      }
    }
    return {
      users: state.users.map(({ id, name, role, active }) => ({ id, name, role, active })),
      applications: applications.filter(item => item.status === 'pending').map(viewApplication),
      invites: invites.map(({ id, expires, revoked }) => ({ id, expires, revoked })),
      duties,
      currentId: member.id, numberPrefixes: numberPrefixes(state),
    };
  }
  if (action === 'setNumberPrefix') {
    const [kind, previous, value] = args;
    assert(['type', 'sample'].includes(kind), '请选择编号类型');
    assert(typeof value === 'string' && /^[A-Z][A-Z0-9]{0,11}$/.test(value), '请输入 1–12 位大写字母或数字，以字母开头');
    const prefixes = numberPrefixes(state);
    assert(previous === prefixes[kind] || value === prefixes[kind], '编号前缀已变更，请刷新后重试');
    if (value !== prefixes[kind]) {
      const field = kind === 'sample' ? '寄样编号前缀' : '规格合集编号前缀';
      state.numberPrefixes = { ...prefixes, [kind]: value };
      audit('修改编号规则', field + ' ' + previous + ' → ' + value);
      Object.assign(state.logs[0], {objectKind: 'settings', objectId: 'number-' + kind, objectName: field,
        changes: [{ field, before: previous, after: value }]});
    }
    return { success: true };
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
      assert(decision === 'approve' && ['buyer', 'admin'].includes(value), '请选择有效岗位');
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
    if (active) {
      assert(['buyer', 'admin'].includes(role), '请选择恢复后的岗位');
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
  const field = sample ? 'ownerId' : 'assigneeId';
  const previous = duty[field];
  duty[field] = destination;
  delete duty.handoverPending;
  audit('指派待交接事项', kind + '/' + id + ' ' + previous + ' → ' + destination);
  return { success: true };
}

module.exports = { membershipAction, readActions, writeActions, publicActions, verifiedPhoneKey };
