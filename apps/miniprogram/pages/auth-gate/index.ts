const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const warehouse = require("../../services/warehouse-api");
const { phoneAuthorizationMessage } = require("../../services/page-utils");

const messages: Record<string, string> = {
  [errorCode.allowlistNotFound]: "此手机号尚未加入白名单，请联系仓库管理员登记。",
  [errorCode.allowlistExpired]: "准入有效期已结束，请联系仓库管理员续期。",
  [errorCode.accountDisabled]: "账号已停用，请联系仓库管理员核实。",
  [errorCode.phoneRequired]: "请授权微信手机号，以核对仓库白名单。",
  PHONE_BIND_REQUIRED: "请授权微信手机号，以核对仓库白名单。",
  UNAVAILABLE: "暂时无法连接仓库，请重试。",
};
Page({
  data: { message: "", busy: false, canBind: true },
  onShow() {
    this.showReason(warehouse.authReason());
  },
  showReason(code: string, fallback?: string) {
    this.setData({
      message: code === 'UNAVAILABLE' ? (fallback || messages.UNAVAILABLE) : (messages[code] || fallback || messages[errorCode.phoneRequired]),
      canBind: ![errorCode.allowlistExpired, errorCode.accountDisabled].includes(code),
    });
  },
  async enter(code?: string) {
    return withSubmitLock(this, async () => {
      try {
        if (code) await warehouse.bindSession(code);
        else await warehouse.startSession();
        wx.reLaunch({ url: "/pages/samples/index" });
      } catch (err) {
        this.showReason(err.code, err.message);
      }
    });
  },
  retry() {
    return this.enter();
  },
  bindPhone(event) {
    if (!event.detail?.code) {
      this.setData({ message: phoneAuthorizationMessage(event.detail || {}) });
      return;
    }
    return this.enter(event.detail.code);
  },
});
