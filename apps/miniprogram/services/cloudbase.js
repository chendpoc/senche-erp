const config = require('../config/cloudbase');
let status = { state: 'uninitialized', appId: '', envId: config.envId, functionName: config.functionName, message: '尚未初始化' };
let verification;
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
  status = { ...status, state: 'initialized', message: '已初始化，连接待验证' };
  return getStatus();
}
function getStatus() { return { ...status }; }
function releaseError(message, code) {
  return Object.assign(new Error(message), { code });
}
async function invoke(action, args) {
  try {
    return await wx.cloud.callFunction({
      name: config.functionName,
      config: { env: config.envId },
      data: { action, args, releaseSha: config.sourceSha },
    });
  } catch {
    throw releaseError('无法连接云仓库，请检查网络后重试', 'UNAVAILABLE');
  }
}
async function checkRelease() {
  const runtime = initialize();
  if (runtime.state !== 'initialized')
    throw releaseError(runtime.message, runtime.state === 'mismatch' ? 'TARGET' : 'SETUP');
  const response = await invoke('checkRelease', []);
  const result = response?.result;
  if (result?.ok === false && result.code === 'SETUP')
    throw releaseError('仓库发布配置未就绪，请联系管理员', 'SETUP');
  const manifest = result?.data;
  const fields = ['appId', 'envId', 'functionName', 'workspaceId', 'sourceSha', 'mode'];
  if (result?.ok !== true || !manifest || fields.some(field => manifest[field] !== config[field]))
    throw releaseError('小程序与云仓库版本不一致，请更新后重试', 'TARGET');
}
function verifyRelease() {
  verification ||= checkRelease().catch(error => {
    verification = undefined;
    throw error;
  });
  return verification;
}
async function callFunction(action, args, beforeSend) {
  const proof = verifyRelease();
  await proof;
  beforeSend?.();
  const response = await invoke(action, args);
  if (response?.result?.ok === false && response.result.code === 'TARGET' && verification === proof) {
    verification = undefined;
  }
  return response;
}
module.exports = { initialize, getStatus, verifyRelease, callFunction };
