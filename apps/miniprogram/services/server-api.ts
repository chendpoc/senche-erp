const config = require('../config/cloudbase');
const { errorCode } = require('../miniprogram_npm/@senche/constants/error-codes');
const { warehouseAction } = require('../miniprogram_npm/@senche/constants/actions');

let session;
let signingIn;
let gateReason = '';
let gateRedirecting = false;
const pending = new Map();
const operationIds = new Map();
const photoPending = new Map();

function failure(message, code, status) {
  const error = new Error(message || '操作未完成，请重试');
  if (code) error.code = code;
  if (status) error.status = status;
  return error;
}
function openGate(reason) {
  session = undefined;
  gateReason = reason || errorCode.sessionRevoked;
  const pages = getCurrentPages();
  const page = pages[pages.length - 1];
  if (gateRedirecting) {
    if (page?.route === 'pages/auth-gate/index') page.showReason?.(gateReason);
    return;
  }
  gateRedirecting = true;
  if (page?.route === 'pages/auth-gate/index') page.showReason?.(gateReason);
  else wx.reLaunch({ url: '/pages/auth-gate/index' });
}
function idempotency() {
  return 'mini-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 14) + Math.random().toString(36).slice(2, 8);
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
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
    action,
    args: method === 'GET' ? [fields] : [fields, options._operationId],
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
  if (pathname === 'excel/ledger' && method === 'GET') return result('excel.ledgerWorkbook');
  if (pathname === 'excel/preview' && method === 'POST') return result('excel.previewImport', body);
  if (pathname === 'excel/commit' && method === 'POST') return result('excel.commitImport', body);
  if (pathname === 'rbac/users' && method === 'GET') return result('rbac.users.list');
  if (pathname === 'rbac/users' && method === 'POST') return result('rbac.users.create');
  if (parts[0] === 'rbac' && parts[1] === 'users' && parts.length === 3 && method === 'PATCH')
    return result('rbac.users.update', { ...body, id: decodeURIComponent(parts[2]) });
  throw failure('该业务接口尚未接入云函数通道', errorCode.actionUnknown, 400);
}
async function callAction(action, args = [], options = {}) {
  const name = config.functionName;
  if (!name) throw failure('仓库云函数尚未配置，请重新准备发布配置', errorCode.setup);
  options.beforeSend?.();
  const data = { action, args };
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
function startSession() {
  if (signingIn) return signingIn;
  signingIn = callAction(warehouseAction.authMpSession, []).then(data => {
    if (!data?.user || !Array.isArray(data.permissions)) throw failure('登录凭据无效', errorCode.unauthorized, 401);
    session = data;
    gateReason = '';
    gateRedirecting = false;
    return data.user;
  }).catch(error => {
    openGate(error.code || errorCode.unavailable);
    throw error;
  }).finally(() => { signingIn = undefined; });
  return signingIn;
}
async function redeemInvite(code) {
  if (typeof code !== 'string' || !code.trim()) throw failure('请输入邀请码', errorCode.invalidArgument, 400);
  const data = await callAction('auth.inviteRedeem', [code.trim()]);
  if (!data?.user || !Array.isArray(data.permissions)) throw failure('准入结果无效', errorCode.unavailable);
  session = data;
  gateReason = '';
  return data.user;
}
async function executeCall(path, options) {
  if (!session && options.auth !== false) await startSession();
  const request = actionRequest(path, options);
  try {
    return await callAction(request.action, request.args, options);
  } catch (error) {
    if (error.status === 401 && options.auth !== false) openGate(error.code || errorCode.sessionRevoked);
    throw error;
  }
}
function call(path, options = {}) {
  const method = options.method || 'GET';
  if (method === 'GET') return executeCall(path, options);
  const fingerprint = JSON.stringify(canonical([path, method, options.body ?? {}]));
  const operationId = options.key || operationIds.get(fingerprint) || idempotency();
  if (!options.key && !operationIds.has(fingerprint)) operationIds.set(fingerprint, operationId);
  const lockKey = operationId + ':' + fingerprint;
  if (pending.has(lockKey)) return pending.get(lockKey);
  const task = executeCall(path, { ...options, _operationId: operationId })
    .then(result => {
      operationIds.delete(fingerprint);
      return result;
    })
    .finally(() => { pending.delete(lockKey); });
  pending.set(lockKey, task);
  return task;
}
async function uploadPhoto({ filePath, requestId, sampleId, scope, beforeSend }) {
  if (!requestId || !scope) throw failure('图片提交信息不完整，请重新提交', errorCode.invalidArgument);
  const key = [requestId, sampleId || '', filePath].join(':');
  if (photoPending.has(key)) return photoPending.get(key);
  const task = (async () => {
    const grant = await callAction('reserveSamplePhoto', [requestId, sampleId || '', scope], { beforeSend });
    const uploaded = await wx.cloud.uploadFile({ cloudPath: grant.cloudPath, filePath });
    const staged = uploaded?.fileID;
    if (!staged) throw failure('图片暂存未完成，请重试', errorCode.unavailable);
    const sealed = await callAction('finalizeSamplePhoto', [requestId, sampleId || '', scope, staged]);
    if (sealed?.fileId) return sealed.fileId;
    throw failure('图片归档未完成，请重试', errorCode.unavailable);
  })().finally(() => { photoPending.delete(key); });
  photoPending.set(key, task);
  return task;
}
async function logout() {
  try { await callAction(warehouseAction.authLogout, []); }
  finally { openGate(errorCode.sessionRevoked); }
}
async function download(path, fileName) {
  if (!session) await startSession();
  const request = actionRequest(path, { method: 'GET' });
  const result = await callAction(request.action, request.args);
  if (!result?.base64) throw failure('文件下载失败', errorCode.unavailable);
  const filePath = wx.env.USER_DATA_PATH + '/' + String(fileName || result.fileName || 'download.xlsx').replace(/[\\/]/g, '_');
  wx.getFileSystemManager().writeFileSync(filePath, result.base64, 'base64');
  return { path: filePath, fileName: result.fileName || fileName };
}

module.exports = {
  call, startSession, redeemInvite, download, logout,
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
