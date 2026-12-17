const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const warehouse = require('../../services/warehouse-api');

const messages: Record<string, string> = {
  INVITE_REQUIRED: '请输入管理员提供的新成员邀请码或微信绑定码。',
  INVITE_INVALID: '邀请码无效，请核对后重试。',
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
Page({
  data: { message: '', inviteCode: '', busy: false },
  onShow() {
    this.showReason(warehouse.authReason());
  },
  showReason(code: string, fallback?: string) {
    this.setData({ message: code === 'UNAVAILABLE' ? (fallback || messages.UNAVAILABLE) : (messages[code] || fallback || messages.INVITE_REQUIRED) });
  },
  input(event) {
    this.setData({ inviteCode: event.detail.value });
  },
  async enter() {
    return withSubmitLock(this, async () => {
      try {
        await warehouse.redeemInvite(this.data.inviteCode);
        wx.reLaunch({ url: '/pages/samples/index' });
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
