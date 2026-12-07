const config = require('../config/cloudbase');
let status = { state: 'uninitialized', appId: '', envId: config.envId, functionName: config.functionName, message: '尚未初始化' };
if (config.sourceSha) status.sourceSha = config.sourceSha;
function initialize() {
  if (status.state !== 'uninitialized') return getStatus();
  if (config.mode === 'unprepared') {
    status = { ...status, state: 'unprepared', message: '缺少有效的云配置，请在仓库根目录准备固定版本后重新编译' };
    return getStatus();
  }
  if (!wx.cloud) { status = { ...status, state: 'unavailable', message: '当前微信基础库不支持云开发' }; return getStatus(); }
  const { appId, envVersion } = wx.getAccountInfoSync().miniProgram;
  status = { ...status, appId };
  if (appId !== config.appId) { status = { ...status, state: 'mismatch', message: 'AppID 与云开发配置不一致' }; return getStatus(); }
  if (config.mode === 'production' && envVersion !== 'release') {
    status = { ...status, state: 'mismatch', message: '共享云配置仅可用于正式发布版本' };
    return getStatus();
  }
  if (config.mode === 'demo' && envVersion === 'release') {
    status = { ...status, state: 'mismatch', message: '演示配置不可用于正式发布版本' };
    return getStatus();
  }
  wx.cloud.init({ env: config.envId, traceUser: true });
  status = { ...status, state: 'initialized', message: '已初始化，连接待验证' };
  return getStatus();
}
function getStatus() { return { ...status }; }
module.exports = { initialize, getStatus };
