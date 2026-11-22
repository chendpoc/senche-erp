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
  'getCreateRequestResult', 'sealCreateRequest', 'reviewCreate',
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
const PENDING_VERSION = 3;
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
// 槽内记录只有协议、原号、意图、核对凭证、冻结参数与内嵌范围全部匹配本次确认时才可重放
function sameScope(a, b) {
  return Boolean(a && b && a.appId === b.appId && a.envId === b.envId && a.workspaceId === b.workspaceId &&
    a.memberId === b.memberId && a.accountId === b.accountId);
}
function pendingEntry(entry, expected) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  // 先验形状再按阶段处理：旧或损坏的槽不能借阶段标记绕过人工核对
  const verifiable = entry.v === PENDING_VERSION && typeof entry.requestId === 'string' && PENDING_ID.test(entry.requestId) &&
    entry.fields && typeof entry.fields === 'object' && !Array.isArray(entry.fields) &&
    PENDING_INTS.includes(entry.intent || '') &&
    (entry.review === undefined || entry.review === '' || PENDING_DIGEST.test(entry.review)) &&
    entry.scope && typeof entry.scope === 'object' && sameScope(entry.scope, expected);
  return {
    v: entry.v, requestId: entry.requestId, fields: entry.fields || {}, scope: entry.scope || null,
    intent: entry.intent || '', review: entry.review || '',
    attempts: Number.isSafeInteger(entry.attempts) ? entry.attempts : 0,
    // 缺字段一律按「结果未知」处理：不得用一次零写入回包证明旧调用已终止
    unresolved: entry.unresolved !== false,
    verifiable: Boolean(verifiable),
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
  return pendingEntry(entry, scope);
};
// 写槽只记录「即将发出」：内容与意图一旦带未知结果发出就不能在此处改写
api.savePendingCreate = ({ workspace, requestId, intent, review, fields }) => {
  const scope = pendingScope(workspace);
  if (!scope) throw new Error('无法确认当前工作区，请重新进入页面后再提交');
  const key = pendingKey(scope);
  const existing = pendingEntry(wx.getStorageSync(key), scope);
  if (existing && existing.requestId !== requestId) throw new Error('上次寄样提交仍待核实，请先核对原编号');
  const nextIntent = intent || '';
  const nextReview = review || '';
  const sameContent = Boolean(existing) && JSON.stringify([existing.fields, existing.intent]) === JSON.stringify([fields, nextIntent]);
  // 结果未知的调用仍在途：改内容或改意图都可能让最后落账的不是操作者核对过的那份
  if (existing && !sameContent && existing.unresolved) throw new Error('原编号已发出但结果未知，修改前请先按原编号核对');
  const entry = {
    v: PENDING_VERSION, scope, requestId, intent: nextIntent, review: nextReview, fields,
    // 同一内容的重发累加次数：核对令牌变化不重置，便于看出该号被发送过几次
    attempts: sameContent ? existing.attempts + 1 : 1,
    // 新槽默认按「可能已发出」处理：只有观察到本次零写入的回包才能清掉未知标记
    unresolved: existing ? existing.unresolved : true,
  };
  wx.setStorageSync(key, entry);
  rememberKey(key);
  return pendingEntry(entry, scope);
};
// 只有观察到本次回包的零写入才能清未知标记；结果未知或写盘失败一律保持冻结
api.markPendingCreate = (workspace, requestId, patch = {}) => {
  const scope = pendingScope(workspace);
  if (!scope) return null;
  const key = pendingKey(scope);
  const entry = pendingEntry(wx.getStorageSync(key), scope);
  if (!entry || entry.requestId !== requestId) return entry;
  const stored = wx.getStorageSync(key);
  wx.setStorageSync(key, {
    ...stored,
    unresolved: patch.unresolved === undefined ? entry.unresolved : Boolean(patch.unresolved),
  });
  return pendingEntry(wx.getStorageSync(key), scope);
};
// 清理只认槽自己记录的固定范围，不用「最近一次使用」这类可变范围
api.clearPendingCreate = (scope, requestId) => {
  if (!scope || typeof scope !== 'object') return;
  const key = pendingKey(scope);
  const entry = pendingEntry(wx.getStorageSync(key), scope);
  if (!entry || (requestId && entry.requestId !== requestId)) return;
  wx.removeStorageSync(key);
  forgetKey(key);
};
module.exports = api;
