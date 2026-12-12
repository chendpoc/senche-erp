const config = require('../config/cloudbase');
const { errorCode } = require('../miniprogram_npm/@senche/constants/error-codes');
const { warehouseAction } = require('../miniprogram_npm/@senche/constants/actions');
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
    throw failure('统一服务地址尚未配置，请重新准备发布配置', errorCode.setup);
  return value;
}
const exitOnDeniedAdmission = new Set([
  errorCode.allowlistNotFound, errorCode.allowlistExpired, errorCode.accountDisabled,
]);
function openGate(reason) {
  authGeneration += 1;
  session = undefined;
  gateReason = reason || errorCode.sessionRevoked;
  if (exitOnDeniedAdmission.has(gateReason)) {
    wx.exitMiniProgram();
    return;
  }
  const pages = getCurrentPages();
  const page = pages[pages.length - 1];
  if (page?.route === 'pages/auth-gate/index') page.showReason?.(gateReason);
  else wx.reLaunch({ url: '/pages/auth-gate/index' });
}
function idempotency(value) {
  return value || 'mini-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14);
}
function invokeWx(api, options) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const succeed = value => { if (!settled) { settled = true; resolve(value); } };
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    let task;
    try { task = api({ ...options, success: succeed, fail }); }
    catch (error) { fail(error); return; }
    if (task && typeof task.then === 'function') task.then(succeed, fail);
  });
}
async function bridge(code) {
  let response;
  try {
    response = await wx.cloud.callFunction({
      name: 'authBridge', config: { env: config.envId }, data: code ? { code } : {},
    });
  } catch (error) {
    throw failure('微信身份桥接不可用，请稍后重试', errorCode.unavailable);
  }
  const result = response?.result;
  if (result?.assertion) return result.assertion;
  throw failure(result?.message || '微信身份验证失败', result?.code || errorCode.unauthorized);
}
async function raw(path, { method = 'GET', body, auth = true, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && session?.access_token) headers.Authorization = 'Bearer ' + session.access_token;
  if (method !== 'GET') headers[httpHeader.idempotencyKey] = idempotency(key);
  let response;
  try {
    response = await invokeWx(wx.request.bind(wx), {
      url: origin() + '/api/' + path,
      method,
      header: headers,
      data: body,
      responseType: 'text',
    });
  } catch (error) {
    throw failure('无法连接统一服务，请检查网络后重试' + (error?.errMsg ? '：' + error.errMsg : ''), errorCode.unavailable);
  }
  let result;
  try { result = typeof response.data === 'string' ? JSON.parse(response.data) : response.data; }
  catch { throw failure('统一服务返回异常', errorCode.unavailable, response.statusCode); }
  if (!result || typeof result !== 'object') throw failure('统一服务返回异常', errorCode.unavailable, response.statusCode);
  if (!result.ok || response.statusCode >= 400)
    throw failure(result.message || '操作未完成，请重试', result.code, response.statusCode);
  return result.data;
}
async function signIn(code, refreshToken) {
  const generation = ++authGeneration;
  const data = refreshToken
    ? await exchange(warehouseAction.authExchangeRefresh, [refreshToken])
    : await exchange(warehouseAction.authExchange, [code ? { code } : {}]);
  if (generation !== authGeneration) throw failure('登录状态已变化', errorCode.sessionRevoked, 401);
  if (!data?.access_token || !Array.isArray(data.permissions)) throw failure('登录凭据无效', errorCode.unauthorized, 401);
  session = { ...data, expiresAt: Date.now() + Number(data.expires_in) * 1000 };
  gateReason = '';
  return data.user;
}
// Session establishment picks the transport from the release configuration. The HTTP path stays the default
// so a filed domain keeps its existing behaviour; see docs/miniprogram-cloud-bridge.md.
async function exchange(action, args) {
  if (config.transport === 'cloud') return callAction(action, args);
  if (action === warehouseAction.authExchangeRefresh)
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
function queryInput(search) {
  const input = {};
  if (!search) return input;
  for (const pair of search.split('&')) {
    const separator = pair.indexOf('=');
    const key = decodeURIComponent((separator < 0 ? pair : pair.slice(0, separator)).replace(/\+/g, ' '));
    const value = decodeURIComponent((separator < 0 ? '' : pair.slice(separator + 1)).replace(/\+/g, ' '));
    if (Object.hasOwn(input, key)) throw failure('请求参数无效', errorCode.invalidArgument, 400);
    input[key] = ['page', 'pageSize', 'limit', 'minPrice', 'maxPrice'].includes(key) && value !== '' && Number.isFinite(Number(value))
      ? Number(value) : value;
  }
  return input;
}
function actionRequest(path, options) {
  const separator = path.indexOf('?');
  const pathname = separator < 0 ? path : path.slice(0, separator);
  const method = options.method || 'GET';
  const parts = pathname.split('/');
  const body = options.body === undefined ? {} : options.body;
  if (method !== 'GET' && (!body || typeof body !== 'object' || Array.isArray(body)))
    throw failure('请求参数无效', errorCode.invalidArgument, 400);
  const input = method === 'GET' ? queryInput(separator < 0 ? '' : path.slice(separator + 1)) : body;
  const result = (action, fields = input) => ({
    action, args: method === 'GET' ? [fields] : [fields, idempotency(options.key)],
  });
  if (pathname === 'auth/web-code' && method === 'POST') return { action: 'issueWebLogin', args: [] };
  if (pathname === 'samples' && method === 'GET') return result('samples.list');
  if (pathname === 'samples' && method === 'POST') return result('samples.create');
  if (pathname === 'samples/pool' && method === 'GET') return result('samples.pool');
  if (pathname === 'samples/reassign' && method === 'POST') return result('samples.reassign');
  if (parts[0] === 'samples' && parts.length === 3 && parts[2] === 'archive' && method === 'POST')
    return result('samples.archive', { ...body, id: decodeURIComponent(parts[1]) });
  if (parts[0] === 'samples' && parts.length === 2) {
    const id = decodeURIComponent(parts[1]);
    if (method === 'GET') return result('samples.detail', { id });
    if (method === 'PATCH') return result('samples.update', { ...body, id });
  }
  if (pathname === 'inbound/receipts' && method === 'GET') return result('inbound.batches');
  if (pathname === 'inbound/receipts' && method === 'POST') return result('inbound.receipts');
  if (pathname === 'inbound/confirm' && method === 'POST') return result('inbound.confirm');
  if (pathname === 'inbound/claim' && method === 'POST') return result('inbound.claim');
  if (parts[0] === 'master' && ['categories', 'suppliers', 'shelves'].includes(parts[1])) {
    const entity = parts[1];
    if (parts.length === 3 && parts[2] === 'lookup' && method === 'GET') return result(`master.${entity}.lookup`);
    if (parts.length === 2 && method === 'POST') return result(`master.${entity}.create`);
    if (parts.length === 3 && parts[2] !== 'lookup') {
      const id = decodeURIComponent(parts[2]);
      if (method === 'GET') return result(`master.${entity}.get`, { id });
      if (method === 'PATCH') return result(`master.${entity}.update`, { ...body, id });
      if (method === 'DELETE') return result(`master.${entity}.delete`, { ...body, id });
    }
  }
  if (pathname === 'qrcode/resolve' && method === 'GET') return result('qrcode.resolve');
  if (pathname === 'audit' && method === 'GET') return result('audit.list');
  if (parts[0] === 'operations' && parts.length === 2 && method === 'GET')
    return result('operations.result', { key: decodeURIComponent(parts[1]) });
  if (pathname === 'rbac/users' && method === 'GET') return result('rbac.users.list');
  if (pathname === 'rbac/users' && method === 'POST') return result('rbac.users.create');
  if (parts[0] === 'rbac' && parts[1] === 'users' && parts.length === 3 && method === 'PATCH')
    return result('rbac.users.update', { ...body, id: decodeURIComponent(parts[2]) });
  throw failure('该业务接口尚未接入云函数通道', errorCode.actionUnknown, 400);
}
async function call(path, options = {}) {
  if (!session && options.auth !== false) await startSession();
  if (session?.expiresAt <= Date.now()) await startSession();
  const send = opts => {
    if (config.transport !== 'cloud') return raw(path, opts);
    const request = actionRequest(path, opts);
    return callAction(request.action, request.args);
  };
  try {
    return await send(options);
  } catch (error) {
    if (error.status === 401 && options.auth !== false && options.retry !== false) {
      await startSession();
      try { return await send({ ...options, retry: false }); }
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
  if (config.transport !== 'cloud') throw failure('该发布未启用云函数通道', errorCode.setup);
  const name = config.functionName;
  if (!name) throw failure('仓库云函数尚未配置，请重新准备发布配置', errorCode.setup);
  options.beforeSend?.();
  const data = { action, args };
  if (session?.access_token) data.access_token = session.access_token;
  if (config.sourceSha) data.sourceSha = config.sourceSha;
  let response;
  try {
    response = await wx.cloud.callFunction({ name, config: { env: config.envId }, data });
  } catch (error) {
    throw failure('无法连接云仓库，请检查网络后重试', errorCode.unavailable);
  }
  const result = response?.result;
  if (!result || typeof result !== 'object') throw failure('云仓库返回异常', errorCode.unavailable);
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
      if (!staged) throw failure('图片暂存未完成，请重试', errorCode.unavailable);
      const sealed = await callAction('finalizeSamplePhoto', [requestId, sampleId || '', scope, staged]);
      if (sealed?.fileId) return sealed.fileId;
      throw failure('图片归档未完成，请重试', errorCode.unavailable);
    } catch (error) {
      // Only a disabled or unconfigured direct channel should degrade; real upload failures must surface.
      if (![errorCode.setup, errorCode.action].includes(error?.code)) throw error;
    }
  }
  // The base64 channel is the last resort and needs the compressed payload, so it is produced lazily.
  const encode = typeof base64 === 'function' ? await base64() : base64;
  const data = await callAction('uploadImage', [encode], { beforeSend });
  if (!data?.fileId) throw failure('图片上传未完成，请重试', errorCode.unavailable);
  return data.fileId;
}
async function uploadAttachment({ mime, bytes, base64 }) {
  const grant = await call('attachments/sign', { method: 'POST', body: { mime, bytes } });
  const response = await invokeWx(wx.request.bind(wx), {
    url: grant.url, method: 'PUT', data: wx.base64ToArrayBuffer(base64),
    header: { 'Content-Disposition': 'attachment', 'Content-Type': mime, 'x-cos-forbid-overwrite': 'true' },
  });
  if (response.statusCode < 200 || response.statusCode >= 300) throw failure('附件上传失败', errorCode.unavailable);
  return grant.object_key;
}
async function logout() {
  let error;
  try {
    if (config.transport === 'cloud') await callAction(warehouseAction.authLogout, []);
    else await raw('auth/logout', { method: 'POST' });
  } catch (cause) {
    error = cause;
  }
  openGate(error?.code || errorCode.phoneRequired);
  if (error) throw error;
}
async function download(path, fileName) {
  if (!session) await startSession();
  if (session?.expiresAt <= Date.now()) await startSession();
  const fetchFile = async () => {
    try {
      return await invokeWx(wx.downloadFile.bind(wx), {
        url: origin() + '/api/' + path,
        header: { Authorization: 'Bearer ' + session?.access_token },
      });
    } catch {
      throw failure('无法连接统一服务，请检查网络后重试', errorCode.unavailable);
    }
  };
  let response = await fetchFile();
  if (response.statusCode === 401) {
    await startSession();
    response = await fetchFile();
  }
  if (response.statusCode === 401) openGate(errorCode.sessionRevoked);
  if (response.statusCode !== 200) throw failure('文件下载失败', errorCode.unavailable, response.statusCode);
  if (!response.tempFilePath) throw failure('文件下载失败', errorCode.unavailable);
  return { path: response.tempFilePath, fileName };
}

module.exports = {
  call, startSession, bindSession: code => signIn(code), uploadAttachment, download, logout,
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
