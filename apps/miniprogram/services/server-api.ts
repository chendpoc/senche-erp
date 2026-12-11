const config = require('../config/cloudbase');
const { errorCode } = require('../miniprogram_npm/@senche/constants/error-codes');
const { httpHeader } = require('../miniprogram_npm/@senche/constants/http');

let session;
let signingIn;
let gateReason = '';
let authGeneration = 0;

function failure(message, code, status) {
  const error = new Error(message || '操作未完成，请重试');
  if (code) error.code = code;
  if (status) error.status = status;
  return error;
}
function origin() {
  const value = String(config.apiOrigin || '').replace(/\/+$/, '');
  if (!/^https:\/\//.test(value) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(value))
    throw failure('统一服务地址尚未配置，请重新准备发布配置', 'SETUP');
  return value;
}
function openGate(reason) {
  authGeneration += 1;
  session = undefined;
  gateReason = reason || errorCode.sessionRevoked;
  const pages = getCurrentPages();
  const page = pages[pages.length - 1];
  if (page?.route !== 'pages/auth-gate/index') wx.reLaunch({ url: '/pages/auth-gate/index' });
}
function idempotency(value) {
  return value || 'mini-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14);
}
async function bridge(code) {
  let response;
  try {
    response = await wx.cloud.callFunction({
      name: 'authBridge', config: { env: config.envId }, data: code ? { code } : {},
    });
  } catch (error) {
    throw failure('微信身份桥接不可用，请稍后重试', 'UNAVAILABLE');
  }
  const result = response?.result;
  if (result?.assertion) return result.assertion;
  throw failure(result?.message || '微信身份验证失败', result?.code || 'UNAUTHORIZED');
}
async function raw(path, { method = 'GET', body, auth = true, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && session?.access_token) headers.Authorization = 'Bearer ' + session.access_token;
  if (method !== 'GET') headers[httpHeader.idempotencyKey] = idempotency(key);
  let response;
  try {
    response = await wx.request({
      url: origin() + '/api/' + path,
      method,
      header: headers,
      data: body,
      responseType: 'text',
    });
  } catch (error) {
    throw failure('无法连接统一服务，请检查网络后重试', 'UNAVAILABLE');
  }
  let result;
  try { result = JSON.parse(response.data); }
  catch { throw failure('统一服务返回异常', 'UNAVAILABLE', response.statusCode); }
  if (!result.ok || response.statusCode >= 400)
    throw failure(result.message || '操作未完成，请重试', result.code, response.statusCode);
  return result.data;
}
async function signIn(code, refreshToken) {
  const generation = ++authGeneration;
  const data = refreshToken
    ? await exchange('auth.exchangeRefresh', [refreshToken])
    : await exchange('auth.exchange', [code ? { code } : {}]);
  if (generation !== authGeneration) throw failure('登录状态已变化', errorCode.sessionRevoked, 401);
  if (!data?.access_token || !Array.isArray(data.permissions)) throw failure('登录凭据无效', 'UNAUTHORIZED', 401);
  session = { ...data, expiresAt: Date.now() + Number(data.expires_in) * 1000 };
  gateReason = '';
  return data.user;
}
// Session establishment picks the transport from the release configuration. The HTTP path stays the default
// so a filed domain keeps its existing behaviour; see docs/miniprogram-cloud-bridge.md.
async function exchange(action, args) {
  if (config.transport === 'cloud') return callAction(action, args);
  if (action === 'auth.exchangeRefresh')
    return raw('auth/refresh', { method: 'POST', body: { refresh_token: args[0] }, auth: false });
  return raw('auth/wechat', { method: 'POST', body: { assertion: await bridge(args[0]?.code) }, auth: false });
}
function startSession() {
  if (signingIn) return signingIn;
  signingIn = signIn(undefined, session?.refresh_token).catch(error => {
    openGate(error.code || errorCode.unavailable);
    throw error;
  }).finally(() => { signingIn = undefined; });
  return signingIn;
}
async function call(path, options = {}) {
  if (!session && options.auth !== false) await startSession();
  if (session?.expiresAt <= Date.now()) await startSession();
  try {
    return await raw(path, options);
  } catch (error) {
    if (error.status === 401 && options.auth !== false && options.retry !== false) {
      await startSession();
      try { return await raw(path, { ...options, retry: false }); }
      catch (retryError) {
        if (retryError.status === 401) openGate(retryError.code || errorCode.sessionRevoked);
        throw retryError;
      }
    }
    if (error.status === 401) openGate(error.code || errorCode.sessionRevoked);
    throw error;
  }
}
// The action channel reaches the same warehouse through wx.cloud.callFunction, which is not subject to the
// request-domain allowlist. See docs/miniprogram-cloud-bridge.md for the two-link model.
async function callAction(action, args = [], options = {}) {
  if (config.transport !== 'cloud') throw failure('该发布未启用云函数通道', 'SETUP');
  const name = config.functionName;
  if (!name) throw failure('仓库云函数尚未配置，请重新准备发布配置', 'SETUP');
  options.beforeSend?.();
  const data = { action, args };
  if (session?.access_token) data.access_token = session.access_token;
  let response;
  try {
    response = await wx.cloud.callFunction({ name, config: { env: config.envId }, data });
  } catch (error) {
    throw failure('无法连接云仓库，请检查网络后重试', 'UNAVAILABLE');
  }
  const result = response?.result;
  if (!result || typeof result !== 'object') throw failure('云仓库返回异常', 'UNAVAILABLE');
  if (!result.ok) throw failure(result.message || '操作未完成，请重试', result.code, result.status);
  return result.data;
}
// Direct-to-storage upload: reserve a signed staging path, push bytes with wx.cloud.uploadFile, then let the
// function verify and seal the object. Falls back to the base64 action when direct upload is disabled.
async function uploadPhoto({ filePath, base64, mime, requestId, sampleId, scope, beforeSend }) {
  if (requestId && scope) {
    try {
      const grant = await callAction('reserveSamplePhoto', [requestId, sampleId || '', scope], { beforeSend });
      const uploaded = await wx.cloud.uploadFile({ cloudPath: grant.cloudPath, filePath });
      const staged = uploaded?.fileID;
      if (!staged) throw failure('图片暂存未完成，请重试', 'UNAVAILABLE');
      const sealed = await callAction('finalizeSamplePhoto', [requestId, sampleId || '', scope, staged]);
      if (sealed?.fileId) return sealed.fileId;
      throw failure('图片归档未完成，请重试', 'UNAVAILABLE');
    } catch (error) {
      // Only a disabled or unconfigured direct channel should degrade; real upload failures must surface.
      if (!['SETUP', 'ACTION'].includes(error?.code)) throw error;
    }
  }
  // The base64 channel is the last resort and needs the compressed payload, so it is produced lazily.
  const encode = typeof base64 === 'function' ? await base64() : base64;
  const data = await callAction('uploadImage', [encode], { beforeSend });
  if (!data?.fileId) throw failure('图片上传未完成，请重试', 'UNAVAILABLE');
  return data.fileId;
}
async function uploadAttachment({ mime, bytes, base64 }) {
  const grant = await call('attachments/sign', { method: 'POST', body: { mime, bytes } });
  const response = await wx.request({
    url: grant.url, method: 'PUT', data: wx.base64ToArrayBuffer(base64),
    header: { 'Content-Disposition': 'attachment', 'Content-Type': mime, 'x-cos-forbid-overwrite': 'true' },
  });
  if (response.statusCode < 200 || response.statusCode >= 300) throw failure('附件上传失败', 'UNAVAILABLE');
  return grant.object_key;
}
async function download(path, fileName) {
  if (!session) await startSession();
  if (session?.expiresAt <= Date.now()) await startSession();
  const fetchFile = async () => {
    try {
      return await wx.downloadFile({
        url: origin() + '/api/' + path,
        header: { Authorization: 'Bearer ' + session?.access_token },
      });
    } catch {
      throw failure('无法连接统一服务，请检查网络后重试', 'UNAVAILABLE');
    }
  };
  let response = await fetchFile();
  if (response.statusCode === 401) {
    await startSession();
    response = await fetchFile();
  }
  if (response.statusCode === 401) openGate(errorCode.sessionRevoked);
  if (response.statusCode !== 200) throw failure('文件下载失败', 'UNAVAILABLE', response.statusCode);
  if (!response.tempFilePath) throw failure('文件下载失败', 'UNAVAILABLE');
  return { path: response.tempFilePath, fileName };
}

module.exports = {
  call, startSession, bindSession: code => signIn(code), uploadAttachment, download,
  callAction, uploadPhoto,
  hasPerm: (code, snapshot) => (snapshot?.permissions ?? session?.permissions ?? []).includes(code),
  authReason: () => gateReason,
  sessionReady: () => Boolean(session),
  usesRbac: () => Boolean(session),
  currentUser: () => session?.user,
  permissions: () => session?.permissions ?? [],
  roleIds: () => session?.roleIds ?? [],
  clearSession: openGate,
  isCloud: true,
};
