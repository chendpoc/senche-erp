const cloudbase = require('./cloudbase');
const config = require('../config/cloudbase');

async function call(action, args = []) {
  const status = cloudbase.initialize();
  if (status.state !== 'initialized') throw new Error(status.message);
  let response;
  try {
    response = await wx.cloud.callFunction({ name: config.functionName, config: { env: config.envId }, data: { action, args } });
  } catch (error) {
    const details = error.errMsg || error.message || '';
    if (/FUNCTION_NOT_FOUND|FunctionName parameter|function not found|\b404\b/i.test(details)) {
      throw new Error('仓库云函数尚未部署，请联系管理员');
    }
    throw new Error('无法连接云仓库，请检查网络后重试');
  }
  const result = response.result;
  if (!result || !result.ok) {
    const error = new Error((result && result.message) || '云仓库返回异常');
    error.code = result && result.code;
    throw error;
  }
  return result.data;
}

const api = { isCloud: true };
[
  'identity', 'getSnapshot', 'getSample', 'resolveCode', 'saveSample', 'deleteSample',
  'shipSample', 'receiveSamples', 'receiptResult', 'disposeUnits', 'openException', 'addExceptionNote',
  'resolveException', 'openUnclaimedParcel', 'linkParcelException', 'addUser', 'handoverUser', 'logScan',
  'getCreateRequestResult', 'sealCreateRequest',
].forEach((action) => { api[action] = (...args) => call(action, args); });

api.uploadImages = async (paths, uploaded) => {
  const files = [];
  for (const path of paths) {
    if (path.startsWith('cloud://')) { files.push(path); continue; }
    if (uploaded.has(path)) { files.push(uploaded.get(path)); continue; }
    const encoding = await new Promise((resolve, reject) => {
      wx.getFileSystemManager().readFile({
        filePath: path, encoding: 'base64', success: (result) => resolve(result.data), fail: reject,
      });
    });
    const { fileId } = await call('uploadImage', [encoding]);
    uploaded.set(path, fileId);
    files.push(fileId);
  }
  return files;
};

async function draftKey() {
  const { user } = await api.getSnapshot();
  return 'senche.cloud.draft.' + config.envId + '.' + user.id;
}
api.getDraft = async () => wx.getStorageSync(await draftKey()) || null;
api.saveDraft = async (form) => wx.setStorageSync(await draftKey(), form);
api.clearDraft = async () => wx.removeStorageSync(await draftKey());

// 未核实的建档请求单独存本机槽，不依赖联网 getSnapshot：按 AppID、环境、工作区、成员与已验证账号区分
const PENDING_VERSION = 2;
const SCOPE_KEY = 'senche.cloud.scope';
const PENDING_PREFIX = 'senche.cloud.pending';
function miniProgramId() {
  try { return wx.getAccountInfoSync().miniProgram.appId; } catch { return config.appId; }
}
function pendingScope(workspace) {
  if (!workspace || !workspace.id || !workspace.memberId || !workspace.accountId) return null;
  return {
    appId: miniProgramId(), envId: config.envId,
    workspaceId: workspace.id, memberId: workspace.memberId, accountId: workspace.accountId,
  };
}
function pendingKey(scope) {
  return [PENDING_PREFIX, scope.appId, scope.envId, scope.workspaceId, scope.memberId, scope.accountId].join('.');
}
// 服务端确认的上一使用范围，仅用于本机定位：不是身份或授权凭据
api.rememberWorkspace = (state) => {
  const scope = pendingScope(state && state.workspace);
  if (scope) wx.setStorageSync(SCOPE_KEY, scope);
  return scope;
};
api.pendingScope = () => {
  let scope = null;
  try { scope = wx.getStorageSync(SCOPE_KEY) || null; } catch { return null; }
  if (!scope || scope.appId !== miniProgramId() || scope.envId !== config.envId) return null;
  return scope;
};
api.readPendingCreate = () => {
  const scope = api.pendingScope();
  if (!scope) return null;
  let entry = null;
  try { entry = wx.getStorageSync(pendingKey(scope)) || null; } catch { return null; }
  return entry && entry.requestId ? entry : null;
};
api.savePendingCreate = ({ workspace, requestId, intent, review, fields }) => {
  const scope = pendingScope(workspace);
  if (!scope) throw new Error('无法确认当前工作区，请重新进入页面后再提交');
  const key = pendingKey(scope);
  // 同一范围只允许一个尚未核实的建档请求，旧号未终结前不换号
  const existing = wx.getStorageSync(key);
  if (existing && existing.requestId && existing.requestId !== requestId) {
    throw new Error('上次寄样提交仍待核实，请先核对原编号');
  }
  wx.setStorageSync(key, {
    v: PENDING_VERSION, requestId, intent: intent || '', review: review || '', fields, sentAt: Date.now(),
  });
};
api.clearPendingCreate = (requestId) => {
  const scope = api.pendingScope();
  if (!scope) return;
  const key = pendingKey(scope);
  const entry = wx.getStorageSync(key);
  if (!entry || (requestId && entry.requestId !== requestId)) return;
  wx.removeStorageSync(key);
};
module.exports = api;
