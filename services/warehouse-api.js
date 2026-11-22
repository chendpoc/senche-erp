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
const PENDING_PREFIX = 'senche.cloud.pending';
const PENDING_INDEX = 'senche.cloud.pending.index';
const PENDING_INTS = ['', 'useExisting', 'createNew'];
const PENDING_ID = /^[A-Za-z0-9-]{16,96}$/;
const PENDING_DIGEST = /^[0-9a-f]{64}$/;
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
function pendingIndex() {
  try { const list = wx.getStorageSync(PENDING_INDEX); return Array.isArray(list) ? list : []; } catch { return []; }
}
function rememberKey(key) {
  const list = pendingIndex();
  if (!list.includes(key)) wx.setStorageSync(PENDING_INDEX, list.concat([key]));
}
function forgetKey(key) {
  const list = pendingIndex().filter((item) => item !== key);
  if (list.length) wx.setStorageSync(PENDING_INDEX, list);
  else wx.removeStorageSync(PENDING_INDEX);
}
// 槽内记录只有协议、原号、意图、核对凭证与冻结参数都完整时才可重放，否则只能转人工核对
function pendingEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const verifiable = entry.v === PENDING_VERSION && typeof entry.requestId === 'string' && PENDING_ID.test(entry.requestId) &&
    entry.fields && typeof entry.fields === 'object' && PENDING_INTS.includes(entry.intent || '') &&
    (entry.review === undefined || entry.review === '' || PENDING_DIGEST.test(entry.review)) &&
    entry.scope && typeof entry.scope === 'object' && (entry.phase === 'sent' || entry.phase === 'reviewed');
  return {
    v: entry.v, requestId: entry.requestId, fields: entry.fields, scope: entry.scope || null,
    intent: entry.intent || '', review: entry.review || '', phase: entry.phase || 'sent',
    sentAt: entry.sentAt || 0, verifiable: Boolean(verifiable),
  };
}
// 离线只报告存在：不读槽内容、不带原号，避免在错误账号下展示或操作他人请求
api.readPendingMarker = () => {
  const prefix = `${PENDING_PREFIX}.${miniProgramId()}.${config.envId}.`;
  const keys = pendingIndex().filter((key) => key.startsWith(prefix));
  const alive = keys.filter((key) => { try { return Boolean(wx.getStorageSync(key)); } catch { return false; } });
  return { exists: alive.length > 0, count: alive.length };
};
// 只有与本次已验证范围（AppID／环境／工作区／成员／账号）完全匹配的槽可以展示、核实、重放、封存与清理
api.readPendingCreate = (workspace) => {
  const scope = pendingScope(workspace);
  if (!scope) return null;
  let entry = null;
  try { entry = wx.getStorageSync(pendingKey(scope)); } catch { return null; }
  return pendingEntry(entry);
};
api.savePendingCreate = ({ workspace, requestId, intent, review, fields, phase }) => {
  const scope = pendingScope(workspace);
  if (!scope) throw new Error('无法确认当前工作区，请重新进入页面后再提交');
  const key = pendingKey(scope);
  const existing = pendingEntry(wx.getStorageSync(key));
  if (existing && existing.requestId !== requestId) throw new Error('上次寄样提交仍待核实，请先核对原编号');
  // 已发出且终态未知的槽只接受原样重放；只有服务端确认「本次未写入」后才允许改写冻结内容
  if (existing && existing.phase !== 'reviewed' &&
    JSON.stringify([existing.fields, existing.intent, existing.review]) !== JSON.stringify([fields, intent || '', review || ''])) {
    throw new Error('原编号已发出，修改前请先核对原编号');
  }
  const entry = {
    v: PENDING_VERSION, scope, requestId, intent: intent || '', review: review || '', fields,
    phase: phase === 'reviewed' ? 'reviewed' : 'sent', sentAt: Date.now(),
  };
  wx.setStorageSync(key, entry);
  rememberKey(key);
  return pendingEntry(entry);
};
// 服务端确认本次调用未写入后，同号的内容与核对凭证可以改写；发出后终态未知则保持冻结
api.markPendingCreate = (workspace, requestId, phase) => {
  const scope = pendingScope(workspace);
  if (!scope) return null;
  const key = pendingKey(scope);
  const entry = pendingEntry(wx.getStorageSync(key));
  if (!entry || entry.requestId !== requestId) return entry;
  wx.setStorageSync(key, { ...wx.getStorageSync(key), phase: phase === 'reviewed' ? 'reviewed' : 'sent' });
  return pendingEntry(wx.getStorageSync(key));
};
// 清理只认槽自己记录的固定范围，不用「最近一次使用」这类可变范围
api.clearPendingCreate = (scope, requestId) => {
  if (!scope || typeof scope !== 'object') return;
  const key = pendingKey(scope);
  const entry = pendingEntry(wx.getStorageSync(key));
  if (!entry || (requestId && entry.requestId !== requestId)) return;
  wx.removeStorageSync(key);
  forgetKey(key);
};
module.exports = api;
