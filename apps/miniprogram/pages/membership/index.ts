const { warehouseRole, permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const api = require('../../services/warehouse-api');
const { confirm, toast, phoneAuthorizationMessage } = require('../../services/page-utils');

const roleOptions = ['外部买手', '样品间管理员', '内部买手'];
const roles = [warehouseRole.buyer, warehouseRole.admin, warehouseRole.internalBuyer];

Page({
  data: { loading: true, busy: false, roleOptions, roleIndex: 0, people: null, error: '' },
  onLoad(options) {
    const adminMode = options.mode === 'admin';
    wx.setNavigationBarTitle({ title: adminMode ? '成员管理' : '手机号登录' });
    this.setData({ adminMode });
  },
  async onShow() {
    if (!this.data.adminMode) {
      wx.reLaunch({ url: '/pages/samples/index', fail: () => this.setData({ loading: false, error: '登录页未能打开，请重试' }) });
      return;
    }
    const session = {};
    this.session = session;
    this.setData({ loading: true, people: null, error: '' });
    if (this.pendingAction) await this.pendingAction;
    if (this.session !== session) return;
    try {
      await this.refresh(session);
    } catch (error) {
      if (this.session === session) this.showError(error);
    } finally {
      if (this.session === session) this.setData({ loading: false, busy: false });
    }
  },
  onHide() {
    this.session = null;
    this.setData({ loading: true, people: null, error: '' });
  },
  onAdmissionLost(error) { this.session = null; this.setData({ people: null, busy: false, loading: false, error: error.message }); },
  onUnload() { this.session = null; },
  showError(error) {
    this.setData({ people: null, error: error.message || '成员信息读取失败，请重试' });
  },
  async run(action) {
    const session = this.session;
    if (!session || this.pendingAction || this.data.loading) return;
    const current = () => this.session === session;
    this.setData({ busy: true, error: '' });
    this.pendingAction = Promise.resolve().then(() => current() && action(current, session)).catch(error => {
      if (current()) this.showError(error);
    });
    try { await this.pendingAction; }
    finally {
      this.pendingAction = null;
      if (current()) this.setData({ busy: false });
    }
  },
  async refresh(session) {
    if (this.session !== session) return;
    if (api.usesRbac?.()) {
      const state = await api.getSnapshot();
      if (!api.hasPerm(permissionCode.sysUserManage, state)) throw new Error('当前账号没有成员管理权限');
    }
    const { users, applications, duties, currentId, webAdminUrl, webPhoneRequired } = await api.getMembershipAdmin();
    if (this.session !== session) return;
    const receivers = users.filter(item => item.active).map(item => ({ ...item, label: item.name + ' · ' + item.id }));
    this.setData({ people: { users, applications, duties: duties.map(duty => ({ ...duty, receivers: receivers.filter(item => !duty.receiverIds || duty.receiverIds.includes(item.id)) })), currentId, webAdminUrl, webPhoneRequired } });
  },
  setRole(event) { this.setData({ roleIndex: Number(event.detail.value) }); },
  authorizeWebPhone(event) {
    const code = event.detail?.code;
    if (typeof code !== 'string' || !code.trim()) { this.setData({ error: phoneAuthorizationMessage(event.detail || {}) }); return; }
    return this.run(async (current, session) => {
      try { await api.loginPhone(code); }
      catch (error) {
        if (!['PHONE_AUTH', 'PHONE_NOT_ALLOWED'].includes(error.code)) throw error;
        if (current()) this.setData({ error: error.message });
        return;
      }
      if (current()) await this.refresh(session);
    });
  },
  issueWebLogin() {
    return this.run(async (current) => {
      if (!await confirm('登录网页后台', '仅在自己的设备打开 ' + this.data.people.webAdminUrl + '，登录码 5 分钟内有效。重新领取会退出之前的网页登录。') || !current()) return;
      const grant = await api.issueWebLogin();
      if (current()) wx.setClipboardData({ data: grant.token, success: () => toast('已复制一次性登录码') });
    });
  },
  approve(event) {
    const { id, name } = event.currentTarget.dataset;
    const index = this.data.roleIndex;
    return this.run(async (current, session) => {
      if (!await confirm('核对并启用', '确认 ' + name + ' 的身份并启用为' + roleOptions[index] + '？')) return;
      if (!current()) return;
      await api.reviewMembership(id, 'approve', roles[index]);
      await this.refresh(session);
      if (current()) toast('成员已启用');
    });
  },
  reject(event) {
    const { id } = event.currentTarget.dataset;
    return this.run(async (current, session) => {
      const reason = await new Promise(resolve => wx.showModal({
        title: '关闭申请', editable: true, placeholderText: '填写原因',
        success: result => resolve(result.confirm ? result.content : ''), fail: () => resolve(''),
      }));
      if (!reason || !current()) return;
      await api.reviewMembership(id, 'reject', reason);
      await this.refresh(session);
      if (current()) toast('申请已关闭');
    });
  },
  toggleActive(event) {
    const { id } = event.currentTarget.dataset;
    const user = this.data.people.users.find(item => item.id === id);
    if (!user) return;
    const index = this.data.roleIndex;
    return this.run(async (current, session) => {
      const description = user.active ? '停用后立即撤销访问，职责移入待指派。' : '恢复为' + roleOptions[index] + '，原有待指派事项保留。';
      if (!await confirm(user.active ? '停用成员' : '恢复成员', user.name + '。' + description)) return;
      if (!current()) return;
      await api.setMemberActive(id, !user.active, roles[index]);
      await this.refresh(session);
      if (current()) toast(user.active ? '成员已停用' : '成员已恢复');
    });
  },
  assign(event) {
    const { kind, id } = event.currentTarget.dataset;
    const duty = this.data.people.duties.find(item => item.kind === kind && item.id === id);
    const receiver = duty?.receivers[Number(event.detail.value)];
    if (!receiver) return;
    return this.run(async (current, session) => {
      if (!await confirm('指派接手人', '确认由 ' + receiver.label + ' 接手？')) return;
      if (!current()) return;
      await api.assignMemberDuty(kind, id, receiver.id);
      await this.refresh(session);
      if (current()) toast('已指派');
    });
  },
});
