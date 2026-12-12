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
  const { appId } = wx.getAccountInfoSync().miniProgram;
  status = { ...status, appId };
  if (appId !== config.appId) { status = { ...status, state: 'mismatch', message: 'AppID 与云开发配置不一致' }; return getStatus(); }
  if (config.mode !== 'production') {
    status = { ...status, state: 'unprepared', message: '发布目标无效，请重新准备正式版本' };
    return getStatus();
  }
  wx.cloud.init({ env: config.envId, traceUser: true });
  status = { ...status, state: 'initialized', message: '云开发已初始化' };
  return getStatus();
}
function getStatus() { return { ...status }; }
function cloudError(message, code) {
  return Object.assign(new Error(message), { code });
}
async function callFunction(action, args, beforeSend) {
  const runtime = initialize();
  if (runtime.state !== 'initialized') {
    throw cloudError(runtime.message, runtime.state === 'mismatch' ? 'TARGET' : 'SETUP');
  }
  beforeSend?.();
  try {
    return await wx.cloud.callFunction({
      name: config.functionName,
      config: { env: config.envId },
      data: { action, args },
    });
  } catch {
    throw cloudError('无法连接云仓库，请检查网络后重试', 'UNAVAILABLE');
  }
}
module.exports = { initialize, getStatus, callFunction };
