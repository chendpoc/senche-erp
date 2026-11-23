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
  'joinStatus', 'getMembershipAdmin', 'applyMembership', 'createInvite', 'revokeInvite',
  'reviewMembership', 'setMemberActive', 'assignMemberDuty', 'loginPhone', 'getSnapshot', 'getSample', 'resolveCode', 'saveSample', 'deleteSample',
  'shipSample', 'receiveSamples', 'receiptResult', 'disposeUnits', 'openException', 'addExceptionNote',
  'receiveLateArrival', 'shelveLateUnit', 'correctLateUnit', 'resolveException', 'openUnclaimedParcel', 'linkParcelException', 'addUser', 'handoverUser', 'logScan',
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
module.exports = api;
