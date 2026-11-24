const api = require('../../services/warehouse-api');
const { confirm, prompt, toast } = require('../../services/page-utils');

const roleOptions = ['采购', '样品间管理员'];
const roles = ['buyer', 'admin'];

Page({
  data: { status: '', loading: true, busy: false, token: '', name: '', roleOptions, roleIndex: 0, people: null, error: '' },
  onLoad(options) {
    this.setData({ adminMode: options.mode === 'admin', token: /^[a-f0-9]{32}$/.test(options.invite) ? options.invite : '' });
  },
  async onShow() { await this.run(() => this.refresh()); },
  async run(action) {
    if (this.data.busy) return;
    this.setData({ busy: true, error: '' });
    try {
      await action();
    } catch (error) {
      if (['IDENTITY', 'MEMBERSHIP'].includes(error.code)) this.setData({ people: null, status: '' });
      this.setData({ error: error.message });
    } finally { this.setData({ loading: false, busy: false }); }
  },
  async refresh() {
    if (this.data.adminMode) {
      const people = await api.getMembershipAdmin();
      people.invites = people.invites.filter(item => !item.revoked && item.expires > Date.now())
        .map(item => ({ ...item, expiresLabel: new Date(item.expires).toLocaleString() }));
      people.receivers = people.users.filter(item => item.active)
        .map(item => ({ ...item, label: item.name + ' · ' + item.id }));
      this.setData({ people });
    } else {
      const result = await api.joinStatus();
      this.setData({ status: result.status, phoneVerified: result.phoneVerified || false, reason: result.reason || '' });
    }
  },
  editNumberPrefix(event) {
    const kind = event.currentTarget.dataset.kind;
    const current = this.data.people?.numberPrefixes?.[kind];
    if (!current) return;
    return this.run(async () => {
      const value = await prompt(kind === 'sample' ? '寄样编号前缀' : '规格合集编号前缀', '1–12 位字母或数字，以字母开头', current);
      if (!value || value.toUpperCase() === current) return;
      try { await api.setNumberPrefix(kind, current, value.toUpperCase()); }
      finally { await this.refresh(); }
      toast('编号前缀已更新');
    });
  },
  setToken(event) { this.setData({ token: event.detail.value.trim() }); },
  setName(event) { this.setData({ name: event.detail.value }); },
  setRole(event) { this.setData({ roleIndex: Number(event.detail.value) }); },
  apply() {
    return this.run(async () => {
      const result = await api.applyMembership(this.data.token, this.data.name);
      this.setData({ status: result.status, token: '', name: '' });
      toast('已提交申请');
    });
  },
  phoneLogin(event) {
    return this.run(async () => {
      if (!event.detail?.code) { toast('未授权手机号'); return; }
      await api.loginPhone(event.detail.code);
      this.setData({ phoneVerified: true });
      toast('手机号已验证');
    });
  },
  createInvite() {
    return this.run(async () => {
      const invite = await api.createInvite();
      this.setData({ newInvite: invite });
      await this.refresh();
    });
  },
  copyInvite() {
    if (this.data.newInvite) wx.setClipboardData({ data: this.data.newInvite.token });
  },
  revokeInvite(event) {
    const { id } = event.currentTarget.dataset;
    return this.run(async () => {
      if (!await confirm('撤销邀请', '撤销后停止新申请，已提交申请继续待核对。')) return;
      await api.revokeInvite(id);
      if (this.data.newInvite?.id === id) this.setData({ newInvite: null });
      await this.refresh();
    });
  },
  approve(event) {
    const { id, name } = event.currentTarget.dataset;
    const index = this.data.roleIndex;
    return this.run(async () => {
      if (!await confirm('核对并启用', '确认 ' + name + ' 的身份并启用为' + roleOptions[index] + '？')) return;
      await api.reviewMembership(id, 'approve', roles[index]);
      await this.refresh();
      toast('成员已启用');
    });
  },
  reject(event) {
    const { id } = event.currentTarget.dataset;
    return this.run(async () => {
      const reason = await new Promise(resolve => wx.showModal({
        title: '关闭申请', editable: true, placeholderText: '填写原因',
        success: result => resolve(result.confirm ? result.content : ''), fail: () => resolve(''),
      }));
      if (!reason) return;
      await api.reviewMembership(id, 'reject', reason);
      await this.refresh();
      toast('申请已关闭');
    });
  },
  toggleActive(event) {
    const { id } = event.currentTarget.dataset;
    const user = this.data.people.users.find(item => item.id === id);
    if (!user) return;
    const index = this.data.roleIndex;
    return this.run(async () => {
      const description = user.active ? '停用后立即撤销访问，职责移入待指派。' : '恢复为' + roleOptions[index] + '，原有待指派事项保留。';
      if (!await confirm(user.active ? '停用成员' : '恢复成员', user.name + '。' + description)) return;
      await api.setMemberActive(id, !user.active, roles[index]);
      await this.refresh();
      toast(user.active ? '成员已停用' : '成员已恢复');
    });
  },
  assign(event) {
    const { kind, id } = event.currentTarget.dataset;
    const receiver = this.data.people.receivers[Number(event.detail.value)];
    if (!receiver) return;
    return this.run(async () => {
      if (!await confirm('指派接手人', '确认由 ' + receiver.label + ' 接手？')) return;
      await api.assignMemberDuty(kind, id, receiver.id);
      await this.refresh();
      toast('已指派');
    });
  },
  openWarehouse() { wx.reLaunch({ url: '/pages/samples/index' }); },
});
