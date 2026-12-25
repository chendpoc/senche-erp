const cloudbase = require('./cloudbase');
const { errorCode } = require('../miniprogram_npm/@senche/constants/error-codes');
const { warehouseAction } = require('../miniprogram_npm/@senche/constants/actions');

const { workspaceId } = require('../config/cloudbase');
const reads = new Map();
let lookupRevision = 0;
function invalidateReads() {
  lookupRevision += 1;
  reads.clear();
}
const lookupActions = new Set(['master.categories.lookup', 'master.shelves.lookup', 'workbench.profile.get']);
const mergedActions = new Set([...lookupActions, 'samples.detail', 'inbound.batches', 'workflow.currentNode', 'profile.get']);
let session;
let signingIn;
let gateReason = '';
let gateRedirecting = false;
const pending = new Map();
const operationIds = new Map();
const photoPending = new Map();
let sessionGeneration = 0;
const maxRetryKeys = 100;
const retryKeyTtl = 30 * 60_000;

function resetPending() {
  sessionGeneration += 1;
  signingIn = undefined;
  invalidateReads();
  pending.clear();
  operationIds.clear();
  photoPending.clear();
}

function failure(message, code, status, traceId = undefined) {
  const error = new Error(message || '操作未完成，请重试');
  if (traceId) {
    error.traceId = traceId;
    if (status >= 500) error.message += '（排查编号 ' + traceId + '）';
  }
  if (code) error.code = code;
  if (status) error.status = status;
  return error;
}
function openGate(reason) {
  resetPending();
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
  if (pathname === 'workflow/execute' && method === 'POST') return result('workflow.executeAction');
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
  if (pathname === 'inbound/preparation' && method === 'GET') return result('inbound.preparation.list');
  if (pathname === 'inbound/preparation' && method === 'POST') return result('inbound.preparation.save');
  if (pathname === 'inbound/receipts' && method === 'GET') return result('inbound.batches');
  if (pathname === 'inbound/receipts' && method === 'POST') return result('inbound.receipts');
  if (pathname === 'inbound/inspect' && method === 'POST') return result('inbound.inspect');
  if (pathname === 'inbound/assign-shelf' && method === 'POST') return result('inbound.assignShelf');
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
  if (pathname === 'excel/ledger-options' && method === 'GET') return result('excel.ledgerOptions');
  if (method === 'GET' && (pathname === 'excel/ledger-preview' || pathname === 'excel/ledger')) {
    if (pathname === 'excel/ledger' && input.query === undefined) return result('excel.ledgerWorkbook');
    let query;
    try {
      query = JSON.parse(input.query);
    } catch {
      throw failure('台账筛选条件无效', errorCode.invalidArgument, 400);
    }
    if (!query || typeof query !== 'object' || Array.isArray(query))
      throw failure('台账筛选条件无效', errorCode.invalidArgument, 400);
    return pathname === 'excel/ledger-preview'
      ? result('excel.ledgerPreview', { query })
      : result('excel.ledgerWorkbook', { query, previewToken: input.previewToken });
  }
  if (pathname === 'excel/reserve' && method === 'POST') return { action: 'excel.reserveImport', args: [{}] };
  if (pathname === 'excel/preview' && method === 'POST') return result('excel.previewImport', body);
  if (pathname === 'excel/commit' && method === 'POST') return result('excel.commitImport', body);
  if (pathname === 'me/profile' && method === 'GET') return result('profile.get');
  if (pathname === 'me/profile' && method === 'PATCH') return result('profile.update');
  if (pathname === 'rbac/users' && method === 'GET') return result('rbac.users.list');
  if (pathname === 'rbac/users' && method === 'POST') return result('rbac.users.create');
  if (parts[0] === 'rbac' && parts[1] === 'users' && parts.length === 3 && method === 'PATCH')
    return result('rbac.users.update', { ...body, id: decodeURIComponent(parts[2]) });
  throw failure('该业务接口尚未接入云函数通道', errorCode.actionUnknown, 400);
}
function callAction(action, args = [], options = {}) {
  if (!session || !mergedActions.has(action) || options.beforeSend)
    return sendAction(action, args, options);
  const key = JSON.stringify(canonical([workspaceId, sessionGeneration, session.user.id,
    session.roleIds, session.permissions, session.access, action, args]));
  const prior = reads.get(key);
  if (prior && prior.expires > Date.now() && !options.fresh) return prior.task;
  const entry = { expires: Infinity, task: sendAction(action, args, options) };
  reads.set(key, entry);
  const drop = () => { if (reads.get(key) === entry) reads.delete(key); };
  entry.task.then(() => {
    if (!lookupActions.has(action)) return drop();
    entry.expires = Date.now() + 30000;
    if (reads.size > 32) drop();
  }, drop);
  return entry.task;
}
async function sendAction(action, args, options) {
  const generation = sessionGeneration;
  const response = await cloudbase.callFunction(action, args, () => {
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    options.beforeSend?.();
  });
  const result = response?.result;
  if (!result || typeof result !== 'object') throw failure('云仓库返回异常', errorCode.unavailable);
  if (!result.ok && generation === sessionGeneration && (result.code === errorCode.accountDisabled ||
      (options.auth !== false && !action.startsWith('auth.') && (result.status === 401 || result.code === errorCode.sessionRevoked))))
    openGate(result.code || errorCode.sessionRevoked);
  if (!result.ok) throw failure(result.message || '操作未完成，请重试', result.code, result.status, result.traceId || response.requestID || response.requestId);
  if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
  if (args.length > 1 || action === 'auth.inviteRedeem') invalidateReads();
  return result.data;
}
function startSession() {
  if (signingIn) return signingIn;
  const generation = sessionGeneration;
  signingIn = callAction(warehouseAction.authMpSession, []).then(data => {
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    if (!data?.user || !Array.isArray(data.permissions)) throw failure('登录凭据无效', errorCode.unauthorized, 401);
    if (session && (session.user.id !== data.user.id ||
        JSON.stringify([session.permissions, session.roleIds, session.access]) !==
        JSON.stringify([data.permissions, data.roleIds, data.access]))) resetPending();
    session = data;
    gateReason = '';
    gateRedirecting = false;
    return data.user;
  }).catch(error => {
    if (generation === sessionGeneration) openGate(error.code || errorCode.unavailable);
    throw error;
  }).finally(() => { if (generation === sessionGeneration) signingIn = undefined; });
  return signingIn;
}
async function redeemInvite(code) {
  if (typeof code !== 'string' || !code.trim()) throw failure('请输入邀请码', errorCode.invalidArgument, 400);
  const generation = sessionGeneration;
  const data = await callAction('auth.inviteRedeem', [code.trim()]);
  if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
  if (!data?.user || !Array.isArray(data.permissions)) throw failure('准入结果无效', errorCode.unavailable);
  if (session?.user.id !== data.user.id) resetPending();
  session = data;
  gateReason = '';
  gateRedirecting = false;
  return data.user;
}
async function executeCall(path, options) {
  const generation = sessionGeneration;
  if (!session && options.auth !== false) await startSession();
  if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
  const request = actionRequest(path, options);
  try {
    const result = await callAction(request.action, request.args, options);
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    return result;
  } catch (error) {
    if (generation === sessionGeneration && error.status === 401 && options.auth !== false) openGate(error.code || errorCode.sessionRevoked);
    throw error;
  }
}
function call(path, options = {}) {
  const method = options.method || 'GET';
  if (method === 'GET' || path.startsWith('auth/')) return executeCall(path, options);
  const generation = sessionGeneration;
  const fingerprint = JSON.stringify(canonical([path, method, options.body ?? {}]));
  // User creation can carry a password. Keep that body out of retry state.
  const cacheable = !(path === 'rbac/users' && method === 'POST');
  const prior = cacheable && operationIds.get(fingerprint);
  const operationId = options.key || (prior && prior.expiresAt > Date.now() && prior.id) || idempotency();
  const lockKey = generation + ':' + (options.key || '') + ':' + fingerprint;
  if (!cacheable) return executeCall(path, { ...options, _operationId: operationId });
  if (pending.has(lockKey)) return pending.get(lockKey);
  if (!options.key) operationIds.delete(fingerprint);
  const task = executeCall(path, { ...options, _operationId: operationId })
    .catch(error => {
      if (generation === sessionGeneration && !options.key && (error.status >= 500 || error.code === errorCode.unavailable)) {
        const now = Date.now();
        for (const [key, value] of operationIds) if (value.expiresAt <= now) operationIds.delete(key);
        if (operationIds.size >= maxRetryKeys) operationIds.delete(operationIds.keys().next().value);
        operationIds.set(fingerprint, { id: operationId, expiresAt: now + retryKeyTtl });
      }
      throw error;
    })
    .finally(() => { pending.delete(lockKey); });
  pending.set(lockKey, task);
  return task;
}

async function uploadPhoto({ filePath, requestId = idempotency(), sampleId, scope, beforeSend, documentName }) {
  if (!requestId || !scope) throw failure('图片提交信息不完整，请重新提交', errorCode.invalidArgument);
  const generation = sessionGeneration;
  const key = [generation, requestId, sampleId || '', filePath, documentName || ''].join(':');
  if (photoPending.has(key)) return photoPending.get(key);
  const task = (async () => {
    const grant = await callAction('reserveSamplePhoto', [requestId, sampleId || '', scope], { beforeSend });
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    const uploaded = await wx.cloud.uploadFile({ cloudPath: grant.cloudPath, filePath });
    const staged = uploaded?.fileID;
    if (!staged) throw failure('图片暂存未完成，请重试', errorCode.unavailable);
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    const sealed = await callAction('finalizeSamplePhoto', [requestId, sampleId || '', scope, staged, ...(documentName ? [documentName] : [])]);
    if (generation !== sessionGeneration) throw failure('会话已变更', errorCode.sessionRevoked, 401);
    if (sealed?.fileId) return sealed.fileId;
    throw failure('图片归档未完成，请重试', errorCode.unavailable);
  })().finally(() => { photoPending.delete(key); });
  photoPending.set(key, task);
  return task;
}
async function uploadImportWorkbook(filePath, memberId) {
  const generation = sessionGeneration;
  const verifySession = () => {
    if (generation !== sessionGeneration || session?.user.id !== memberId)
      throw failure('会话已变更，请重新进入', errorCode.sessionRevoked, 401);
  };
  verifySession();
  const grant = await call('excel/reserve', { method: 'POST' });
  verifySession();
  if (!grant?.cloudPath || !grant.ticket) throw failure('无法申请工作簿上传路径', errorCode.unavailable);
  let uploaded;
  try {
    uploaded = await wx.cloud.uploadFile({ cloudPath: grant.cloudPath, filePath });
  } catch {
    verifySession();
    throw failure('工作簿上传失败，请重试', errorCode.unavailable);
  }
  verifySession();
  if (!uploaded?.fileID) throw failure('工作簿上传未完成，请重试', errorCode.unavailable);
  return { fileId: uploaded.fileID, ticket: grant.ticket };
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
  callAction, uploadPhoto, uploadImportWorkbook,
  hasPerm: (code, snapshot) => (snapshot?.permissions ?? session?.permissions ?? []).includes(code),
  authReason: () => gateReason,
  lookupRevision: () => lookupRevision,
  sessionReady: () => Boolean(session),
  usesRbac: () => Boolean(session),
  currentUser: () => session?.user,
  permissions: () => session?.permissions ?? [],
  roleIds: () => session?.roleIds ?? [],
  clearSession: openGate,
  isCloud: true,
};
