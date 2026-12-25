const { warehouseRole, permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
const api = require('../../services/warehouse-api');
const { confirm, toast } = require('../../services/page-utils');

const roleOptions = ['外部买手', '样品间管理员', '内部买手'];
const roles = [warehouseRole.buyer, warehouseRole.admin, warehouseRole.internalBuyer];
const roleNames = {
  buyer: '外部买手',
  admin: '样品间管理员',
  internalBuyer: '内部买手',
  external_buyer: '外部买手',
  warehouse_manager: '样品间管理员',
  internal_buyer: '内部买手',
};

Page({
  data: {
    loading: true,
    busy: false,
    canManage: false,
    adminMode: false,
    roleOptions,
    roleIndex: 0,
    people: null,
    filteredUsers: [],
    search: '',
    error: '',
    confirmUser: null,
    stopError: '',
    handoverTarget: null,
    handoverReceivers: [],
    handoverIndex: 0,
    handoverTo: '',
    disableAfter: false,
    handoverError: '',
    handoverResult: null,
  },
  onLoad(options) {
    const adminMode = options.mode === 'admin';
    wx.setNavigationBarTitle({ title: adminMode ? '成员管理' : '仓库准入' });
    this.setData({ adminMode });
  },
  goBack() {
    if (getCurrentPages().length > 1) wx.navigateBack();
    else wx.reLaunch({ url: '/pages/samples/index' });
  },
  noop() {},
  async onShow() {
    if (!this.data.adminMode) {
      wx.reLaunch({ url: '/pages/samples/index', fail: () => this.setData({ loading: false, error: '登录页未能打开，请重试' }) });
      return;
    }
    const session = {};
    this.session = session;
    this.setData({ loading: true, people: null, filteredUsers: [], canManage: false, error: '', confirmUser: null, handoverTarget: null, handoverResult: null });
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
    this.setData({
      loading: true,
      canManage: false,
      people: null,
      filteredUsers: [],
      search: '',
      error: '',
      confirmUser: null,
      stopError: '',
      handoverTarget: null,
      handoverReceivers: [],
      handoverResult: null,
    });
  },
  onAdmissionLost(error) {
    this.session = null;
    this.setData({
      people: null,
      filteredUsers: [],
      canManage: false,
      busy: false,
      loading: false,
      error: error.message,
      confirmUser: null,
      stopError: '',
      handoverTarget: null,
      handoverReceivers: [],
      handoverTo: '',
      handoverResult: null,
    });
  },
  onUnload() { this.session = null; },
  showError(error) {
    this.setData({
      people: null,
      filteredUsers: [],
      canManage: false,
      confirmUser: null,
      handoverTarget: null,
      handoverReceivers: [],
      handoverTo: '',
      handoverResult: null,
      error: error.message || '成员信息读取失败，请重试',
    });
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
    const result = await api.getMembershipAdmin();
    if (this.session !== session) return;
    const users = (result.users || []).map(item => ({
      ...item,
      initial: Array.from(String(item.name || ''))[0] || '—',
      roleLabel: roleNames[item.role] || (item.role_ids || []).map(id => roleNames[id] || id).join('、') || '—',
      bindingLabel: typeof item.wechat_bound === 'boolean' ? (item.wechat_bound ? '微信已绑定' : '微信未绑定') : '—',
    }));
    const receivers = users.filter(item => item.active).map(item => ({ ...item, label: item.name + ' · ' + item.id }));
    const duties = (result.duties || []).map(duty => ({
      ...duty,
      receivers: receivers.filter(item => !duty.receiverIds || duty.receiverIds.includes(item.id)),
    }));
    const people = {
      users,
      applications: result.applications || [],
      duties,
      currentId: result.currentId,
      webAdminUrl: result.webAdminUrl,
      webPhoneRequired: result.webPhoneRequired,
    };
    this.setData({ canManage: true, people, filteredUsers: this.matchUsers(users, this.data.search) });
  },
  matchUsers(users, text) {
    const keyword = String(text || '').trim().toLowerCase();
    return (users || []).filter(item => String(item.name || '').toLowerCase().includes(keyword));
  },
  searchMembers(event) {
    const search = String(event.detail.value || '');
    this.setData({ search, filteredUsers: this.matchUsers(this.data.people?.users, search) });
  },
  setRole(event) { this.setData({ roleIndex: Number(event.detail.value) }); },
  openWebLogin() {
    return this.issueWebLogin();
  },
  issueWebLogin() {
    return this.run(async (current) => {
      if (!await confirm('登录网页后台', '仅在自己的设备打开 ' + this.data.people.webAdminUrl + '。登录码只能使用一次，领取后请立即使用。') || !current()) return;
      const grant = await api.issueWebLogin();
      if (current()) wx.setClipboardData({ data: grant.token, success: () => toast('已复制一次性登录码') });
    });
  },
  askStop(event) {
    if (!this.data.canManage || this.data.busy) return;
    const user = this.data.people?.users.find(item => item.id === event.currentTarget.dataset.id);
    if (!user?.active || user.id === this.data.people.currentId) return;
    this.setData({ confirmUser: user, stopError: '' });
  },
  cancelStop() {
    if (!this.data.busy) this.setData({ confirmUser: null, stopError: '' });
  },
  confirmStop() {
    const user = this.data.confirmUser;
    if (!user || !this.data.canManage) return;
    return this.run(async (current, session) => {
      try {
        await api.setMemberActive(user.id, false, user.role);
        if (!current()) return;
        this.setData({ confirmUser: null, stopError: '' });
        await this.refresh(session);
        if (current()) toast('成员已停用');
      } catch (error) {
        if (current()) this.setData({ stopError: error.message || '停用失败，请重试' });
      }
    });
  },
  restoreUser(event) {
    const user = this.data.people?.users.find(item => item.id === event.currentTarget.dataset.id);
    if (!user || user.active || !this.data.canManage) return;
    return this.run(async (current, session) => {
      if (!await confirm('恢复成员', '确认恢复 ' + user.name + ' 的访问权限？')) return;
      if (!current()) return;
      await api.setMemberActive(user.id, true, user.role);
      await this.refresh(session);
      if (current()) toast('成员已恢复');
    });
  },
  openHandover(event) {
    if (!this.data.canManage || this.data.busy) return;
    const user = this.data.people?.users.find(item => item.id === event.currentTarget.dataset.id);
    if (!user || user.id === this.data.people.currentId) return;
    const receivers = this.data.people.users.filter(item => item.active && item.id !== user.id);
    this.setData({
      confirmUser: null,
      handoverTarget: user,
      handoverReceivers: receivers,
      handoverIndex: 0,
      handoverTo: receivers[0]?.id || '',
      disableAfter: false,
      handoverError: '',
      handoverResult: null,
    });
  },
  chooseHandoverTo(event) {
    const handoverIndex = Number(event.detail.value);
    this.setData({ handoverIndex, handoverTo: this.data.handoverReceivers[handoverIndex]?.id || '', handoverError: '' });
  },
  changeDisableAfter(event) { this.setData({ disableAfter: Boolean(event.detail.value) }); },
  closeHandover() {
    if (!this.data.busy) this.setData({ handoverTarget: null, handoverError: '', handoverReceivers: [], handoverTo: '' });
  },
  submitHandover() {
    const source = this.data.handoverTarget;
    const receiver = this.data.handoverReceivers.find(item => item.id === this.data.handoverTo);
    if (!source || !receiver || !this.data.canManage) {
      this.setData({ handoverError: '请选择启用的接手人' });
      return;
    }
    const disableAfter = this.data.disableAfter;
    return this.run(async (current, session) => {
      let result;
      try {
        const transferred = await api.handoverUser(source.id, receiver.id);
        if (!current()) return;
        result = {
          ids: transferred.ids || [],
          fromName: source.name,
          toName: receiver.name,
          handoverError: '',
          disableError: '',
          refreshError: '',
          disabled: false,
          title: '样品交接完成',
        };
        this.setData({ handoverResult: result, handoverTarget: null, handoverReceivers: [], handoverTo: '' });
      } catch (error) {
        if (!current()) return;
        this.setData({
          handoverTarget: null,
          handoverReceivers: [],
          handoverTo: '',
          handoverResult: {
            ids: [],
            fromName: source.name,
            toName: receiver.name,
            handoverError: error.message || '交接失败，请刷新核对后重试',
            disableError: '',
            refreshError: '',
            disabled: false,
            title: '交接未全部完成',
          },
        });
        return;
      }
      if (disableAfter) {
        try {
          await api.setMemberActive(source.id, false, source.role);
          if (current()) {
            result = { ...result, disabled: true, title: '交接与停用已完成' };
            this.setData({ handoverResult: result });
          }
        } catch (error) {
          if (current()) {
            result = { ...result, disableError: error.message || '样品已移交，但成员停用失败', title: '样品已移交，停用未完成' };
            this.setData({ handoverResult: result });
          }
        }
      }
      try {
        await this.refresh(session);
      } catch (error) {
        if (current()) this.setData({ handoverResult: { ...result, refreshError: error.message || '名单刷新失败，请稍后重试' } });
      }
    });
  },
  closeHandoverResult() {
    if (!this.data.busy) this.setData({ handoverResult: null });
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
