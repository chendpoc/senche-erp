const config = require('../config/cloudbase');
let status = { state: 'uninitialized', appId: '', envId: config.envId, functionName: config.functionName, message: '尚未初始化' };
if (config.sourceSha) status.sourceSha = config.sourceSha;
function initialize() {
  if (status.state !== 'uninitialized') return getStatus();
  if (!wx.cloud) { status = { ...status, state: 'unavailable', message: '当前微信基础库不支持云开发' }; return getStatus(); }
  const appId = wx.getAccountInfoSync().miniProgram.appId;
  status = { ...status, appId };
  if (appId !== config.appId) { status = { ...status, state: 'mismatch', message: 'AppID 与云开发配置不一致' }; return getStatus(); }
  wx.cloud.init({ env: config.envId, traceUser: true });
  status = { ...status, state: 'initialized', message: '已初始化，连接待验证' };
  return getStatus();
}
function getStatus() { return { ...status }; }
module.exports = { initialize, getStatus };
