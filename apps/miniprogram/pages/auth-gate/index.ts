const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const warehouse = require('../../services/warehouse-api');

const messages: Record<string, string> = {
  INVITE_REQUIRED: '请输入管理员提供的 12 位邀请码，完成准入后进入样品库。',
  INVITE_INVALID: '邀请码无效，请核对后重新输入。',
  ACCOUNT_EXISTS: '账号已存在，请直接登录。',
  INVITE_EXHAUSTED: '邀请码已用完，请联系管理员。',
  INVITE_USED: '邀请码已使用，请联系管理员。',
  INVITE_REVOKED: '邀请码已撤销，请联系管理员。',
  INVITE_EXPIRED: '邀请码已过期，请联系管理员。',
  IDENTITY_CONFLICT: '当前微信或目标账号已绑定其他身份，请联系管理员。',
  [errorCode.accountDisabled]: '账号已停用或移除，请联系管理员。',
  FORBIDDEN: '当前账号没有小程序访问权限，请联系管理员。',
  [errorCode.target]: '小程序与云仓库配置不一致，请联系管理员。',
  [errorCode.setup]: '仓库发布配置未就绪，请联系管理员。',
  UNAVAILABLE: '暂时无法连接仓库，请重试。',
};
const invitePatterns = [/^[2-9A-HJ-NP-Z]{12}$/i, /^[A-Za-z0-9_-]{20,128}$/];
function inviteError(value: string) {
  if (!value) return '';
  return invitePatterns.some((pattern) => pattern.test(value))
    ? ''
    : '邀请码应为 12 位字母数字，或管理员提供的绑定码';
}
Page({
  data: { message: '', inviteCode: '', inviteError: '', busy: false },
  onShow() {
    this.showReason(warehouse.authReason?.() || '');
  },
  showReason(code: string, fallback?: string) {
    this.setData({ message: code === 'UNAVAILABLE' ? (fallback || messages.UNAVAILABLE) : (messages[code] || fallback || messages.INVITE_REQUIRED) });
  },
  input(event) {
    const inviteCode = String(event.detail.value || '').trim();
    this.setData({ inviteCode, inviteError: inviteError(inviteCode) });
  },
  async enter() {
    const inviteCode = String(this.data.inviteCode || '').trim();
    const error = inviteError(inviteCode);
    if (!inviteCode || error) {
      this.setData({ inviteError: error || '请输入邀请码' });
      return;
    }
    return withSubmitLock(this, async () => {
      try {
        await warehouse.redeemInvite(inviteCode);
        const profile = typeof warehouse.getProfile === 'function' ? await warehouse.getProfile() : { complete: true };
        wx.reLaunch({ url: profile && profile.complete ? '/pages/samples/index' : '/pages/profile/index?required=1' });
      } catch (err) {
        this.showReason(err.code, err.message);
      }
    });
  },
  async retry() {
    return withSubmitLock(this, async () => {
      try {
        await warehouse.startSession();
        wx.reLaunch({ url: '/pages/samples/index' });
      } catch (err) {
        this.showReason(err.code, err.message);
      }
    });
  },
});
