const api = require('../../services/warehouse-api');
const { confirm, toast } = require('../../services/page-utils');

const roleOptions = ['采购', '样品间管理员'];
const roles = ['buyer', 'admin'];

Page({
  data: { status: '', loading: true, busy: false, token: '', name: '', roleOptions, roleIndex: 0, people: null, error: '' },
  onLoad(options) {
    const adminMode = options.mode === 'admin';
    wx.setNavigationBarTitle({ title: adminMode ? '成员管理' : '加入仓库' });
    this.setData({ adminMode, token: /^[a-f0-9]{32}$/.test(options.invite) ? options.invite : '' });
  },
  async onShow() {
    const session = {};
    this.session = session;
    this.setData({ loading: true, people: null, newInvite: null, status: '', phoneVerified: false, error: '' });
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
    this.setData({ loading: true, people: null, newInvite: null, status: '', phoneVerified: false, error: '' });
  },
  onUnload() { this.session = null; },
  showError(error) {
    const clear = this.data.adminMode || ['IDENTITY', 'MEMBERSHIP'].includes(error.code);
    if (clear) this.setData({ people: null, newInvite: null, status: '', phoneVerified: false });
    this.setData({ error: error.message || '成员信息读取失败，请重试' });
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
    if (this.data.adminMode) {
      const people = await api.getMembershipAdmin();
      if (this.session !== session) return;
      people.invites = people.invites.filter(item => !item.revoked && item.expires > Date.now())
        .map(item => ({ ...item, expiresLabel: new Date(item.expires).toLocaleString() }));
      people.receivers = people.users.filter(item => item.active)
        .map(item => ({ ...item, label: item.name + ' · ' + item.id }));
      this.setData({ people });
    } else {
      const result = await api.joinStatus();
      if (this.session !== session) return;
      this.setData({ status: result.status, phoneVerified: result.phoneVerified || false, reason: result.reason || '' });
    }
  },
  setToken(event) { this.setData({ token: event.detail.value.trim() }); },
  setName(event) { this.setData({ name: event.detail.value }); },
  setRole(event) { this.setData({ roleIndex: Number(event.detail.value) }); },
  apply() {
    return this.run(async (current) => {
      const result = await api.applyMembership(this.data.token, this.data.name);
      if (!current()) return;
      this.setData({ status: result.status, token: '', name: '' });
      toast('已提交申请');
    });
  },
  phoneLogin(event) {
    return this.run(async (current) => {
      if (!event.detail?.code) { toast('未授权手机号'); return; }
      await api.loginPhone(event.detail.code);
      if (!current()) return;
      this.setData({ phoneVerified: true });
      toast('手机号已验证');
    });
  },
  issueWebLogin() {
    return this.run(async (current) => {
      if (!await confirm('登录网页后台', '仅在自己的设备打开 ' + this.data.people.webAdminUrl + '，登录码 5 分钟内有效。重新领取会退出之前的网页登录。') || !current()) return;
      const grant = await api.issueWebLogin();
      if (current()) wx.setClipboardData({ data: grant.token, success: () => toast('已复制一次性登录码') });
    });
  },
  createInvite() {
    return this.run(async (current, session) => {
      const invite = await api.createInvite();
      if (!current()) return;
      this.setData({ newInvite: invite });
      await this.refresh(session);
    });
  },
  copyInvite() {
    if (this.data.newInvite) wx.setClipboardData({ data: this.data.newInvite.token });
  },
  revokeInvite(event) {
    const { id } = event.currentTarget.dataset;
    return this.run(async (current, session) => {
      if (!await confirm('撤销邀请', '撤销后停止新申请，已提交申请继续待核对。')) return;
      if (!current()) return;
      await api.revokeInvite(id);
      if (!current()) return;
      if (this.data.newInvite?.id === id) this.setData({ newInvite: null });
      await this.refresh(session);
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
    const receiver = this.data.people.receivers[Number(event.detail.value)];
    if (!receiver) return;
    return this.run(async (current, session) => {
      if (!await confirm('指派接手人', '确认由 ' + receiver.label + ' 接手？')) return;
      if (!current()) return;
      await api.assignMemberDuty(kind, id, receiver.id);
      await this.refresh(session);
      if (current()) toast('已指派');
    });
  },
  openWarehouse() { wx.reLaunch({ url: '/pages/samples/index' }); },
});
