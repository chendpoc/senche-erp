const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const warehouse = require('../../services/warehouse-api');

const messages: Record<string, string> = {
  INVITE_REQUIRED: '请输入管理员提供的 12 位邀请码，完成准入后进入样品库。',
  INVITE_INVALID: '邀请码无效，请核对后重新输入。',
  INVITE_NOT_FOUND: '邀请码无效，请核对后重新输入。',
  ACCOUNT_EXISTS: '账号已存在，请点击“重新检查准入”直接登录。',
  INVITE_EXHAUSTED: '邀请码已用完，请联系管理员获取新的邀请码。',
  INVITE_USED: '邀请码已使用，请联系管理员获取新的邀请码。',
  INVITE_REVOKED: '邀请码已撤销，请联系管理员获取新的邀请码。',
  INVITE_EXPIRED: '该邀请码已过期，请联系管理员获取新的邀请码。',
  IDENTITY_CONFLICT: '当前微信或目标账号已绑定其他身份，请联系管理员。',
  [errorCode.accountDisabled]: '账号已停用或移除，请联系管理员。',
  [errorCode.membership]: '当前账号尚未加入该工作区，请使用有效邀请码。',
  [errorCode.identity]: '微信身份校验失败，请重新检查准入。',
  [errorCode.sessionRevoked]: '登录状态已失效，请重新检查准入。',
  [errorCode.unauthorized]: '登录凭据无效，请重新检查准入。',
  FORBIDDEN: '当前账号没有小程序访问权限，请联系管理员。',
  [errorCode.phoneRequired]: '当前账号还需完善准入信息，请联系管理员。',
  [errorCode.target]: '小程序与云仓库配置不一致，请联系管理员。',
  [errorCode.setup]: '仓库发布配置未就绪，请联系管理员。',
  [errorCode.authSetup]: '微信准入配置未就绪，请联系管理员。',
  [errorCode.invalidArgument]: '邀请码格式不正确，请核对后重新输入。',
  [errorCode.invalidInput]: '邀请码格式不正确，请核对后重新输入。',
  UNAVAILABLE: '暂时无法连接仓库，请检查网络后重试。',
  [errorCode.internalError]: '服务暂时异常，请稍后重试。',
  TOO_MANY_REQUESTS: '尝试次数过多，请稍后重试。',
  RATE_LIMITED: '尝试次数过多，请稍后重试。',
  TIMEOUT: '验证超时，请检查网络后重试。',
};
const invitePatterns = [/^[2-9A-HJ-NP-Z]{12}$/i, /^[A-Za-z0-9_-]{20,128}$/];
function inviteError(value: string) {
  if (!value) return '';
  return invitePatterns.some((pattern) => pattern.test(value))
    ? ''
    : '邀请码应为 12 位字母数字，或管理员提供的绑定码';
}

Page({
  data: { message: '', authReason: '', inviteCode: '', inviteError: '', busy: false, heroStyle: 'padding-top:64px' },
  onLoad() {
    try {
      const windowInfo = typeof wx.getWindowInfo === 'function' ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const capsule = typeof wx.getMenuButtonBoundingClientRect === 'function' ? wx.getMenuButtonBoundingClientRect() : null;
      const top = Math.max(48, (capsule?.bottom || (windowInfo.statusBarHeight || 20) + 44) + 32);
      this.setData({ heroStyle: 'padding-top:' + top + 'px' });
    } catch (error) {
      this.setData({ heroStyle: 'padding-top:64px' });
    }
  },
  onShow() {
    if (!this.data.busy) this.showReason(warehouse.authReason?.() || '');
  },
  onHide() {
    this.authAttempt = null;
    this.setData({ inviteCode: '', inviteError: '', message: '', authReason: '', busy: false });
  },
  onUnload() { this.authAttempt = null; },
  showReason(code: string, fallback?: string) {
    const message = code === 'UNAVAILABLE'
      ? (fallback || messages.UNAVAILABLE)
      : (messages[code] || fallback || (code ? '暂时无法完成准入，请重试。' : ''));
    this.setData({ message, authReason: code || '' });
  },
  input(event) {
    if (this.data.busy) return;
    const inviteCode = String(event.detail.value || '').trim();
    this.setData({ inviteCode, inviteError: inviteError(inviteCode), message: '', authReason: '' });
  },
  clearInvite() {
    if (!this.data.busy) this.setData({ inviteCode: '', inviteError: '', message: '', authReason: '' });
  },
  async pasteInvite() {
    if (this.data.busy) return;
    try {
      const value = await new Promise((resolve, reject) => wx.getClipboardData({
        success: result => resolve(String(result.data || '').trim()),
        fail: reject,
      }));
      if (this.data.busy) return;
      const inviteCode = String(value || '');
      this.setData({ inviteCode, inviteError: inviteError(inviteCode), message: '', authReason: '' });
    } catch (error) {
      if (!this.data.busy) wx.showToast({ title: '无法读取剪贴板，请手动输入', icon: 'none' });
    }
  },
  async enter() {
    if (this.data.busy) return;
    const inviteCode = String(this.data.inviteCode || '').trim();
    const error = inviteError(inviteCode);
    if (!inviteCode || error) {
      this.setData({ inviteError: error || '请输入邀请码' });
      return;
    }
    const attempt = {};
    this.authAttempt = attempt;
    const current = () => this.authAttempt === attempt && String(this.data.inviteCode || '').trim() === inviteCode;
    return withSubmitLock(this, async () => {
      try {
        await warehouse.redeemInvite(inviteCode);
        if (!current()) return;
        const profile = typeof warehouse.getProfile === 'function' ? await warehouse.getProfile() : { complete: true };
        if (!current()) return;
        wx.reLaunch({ url: profile && profile.complete ? '/pages/samples/index' : '/pages/profile/index?required=1' });
      } catch (err) {
        if (current()) this.showReason(err.code, err.message);
      }
    }, {}, current);
  },
  async retry() {
    if (this.data.busy) return;
    const attempt = {};
    this.authAttempt = attempt;
    const current = () => this.authAttempt === attempt;
    return withSubmitLock(this, async () => {
      try {
        await warehouse.startSession();
        if (!current()) return;
        wx.reLaunch({ url: '/pages/samples/index' });
      } catch (err) {
        if (current()) this.showReason(err.code, err.message);
      }
    }, {}, current);
  },
});
