const cloudbase = require('./cloudbase');
const config = require('../config/cloudbase');
const { preparePhoto } = require('./sample-photo');
const { activePage, showAdmission } = require('./page-utils');

let firstCloudFailure;
let session;
let signingIn;
let authEnabled = false;
let gateReason = '';
let authGeneration = 0;

function clearSession(reason) {
  authGeneration++;
  session = null;
  gateReason = reason;
}
function openGate(reason) {
  clearSession(reason);
  const page = activePage();
  if (page?.route !== 'pages/auth-gate/index' && !page?.admissionRedirecting) {
    if (page) page.admissionRedirecting = true;
    wx.reLaunch({ url: '/pages/auth-gate/index', fail: () => { if (page) page.admissionRedirecting = false; } });
  }
}
async function signIn(code, refreshToken) {
  const generation = ++authGeneration;
  let data;
  if (code) data = await invoke('auth.mpBindPhone', [{ code }]);
  else if (refreshToken) data = await invoke('auth.refresh', [{ refresh_token: refreshToken }]);
  else data = await invoke('auth.mpSession', []);
  if (generation !== authGeneration) throw new Error('登录状态已变化');
  if (!data?.access_token || !Array.isArray(data.permissions)) throw new Error('登录凭据无效');
  session = { ...data, expiresAt: Date.now() + Number(data.expires_in) * 1000 };
  gateReason = '';
  return data.user;
}
function startSession() {
  authEnabled = true;
  if (signingIn) return signingIn;
  signingIn = signIn(undefined, session?.refresh_token).catch(error => {
    openGate(error.code || 'UNAVAILABLE');
    throw error;
  }).finally(() => { signingIn = null; });
  return signingIn;
}
function hasPerm(code, snapshot) {
  const permissions = snapshot?.permissions ?? session?.permissions;
  return Array.isArray(permissions) && permissions.includes(code);
}
const errorKinds = [
  ['function-not-found', /FUNCTION_NOT_FOUND|FunctionName parameter|function not found|\b404\b/i, 'function not found'],
  ['permission', /permission denied|PERMISSION_DENIED|unauthori[sz]ed|forbidden/i, 'permission denied'],
  ['timeout', /timed? ?out|timeout/i, 'timeout'],
  ['network', /network|连接失败|请求失败/i, 'network failure'],
  ['target-mismatch', /\bTARGET\b/, 'release target mismatch'],
];
function describeFailure(action, error, origin) {
  const details = String(error?.errMsg || error?.message || '').slice(0, 2048);
  const rawCode = String(error?.errCode ?? error?.code ?? '').trim();
  const [kind, , errMsg] = errorKinds.find(([, pattern]) => pattern.test(rawCode + ' ' + details)) ||
    [origin, null, origin === 'business' ? 'warehouse rejected the request' : 'unclassified Cloud SDK failure'];
  // SDK messages can contain inputs, credentials or URLs. Keep only a fixed category and known code shapes.
  const knownCode = /^-?\d{1,9}$|^(?:FUNCTION(?:S)?|NETWORK|TIMEOUT|DATABASE|PERMISSION|WX|TCB)_[A-Z0-9_]{1,35}$|^(?:TARGET|SIGNING|SETUP|UNAVAILABLE|IMAGE|IMAGE_SIZE|IMAGE_COMPRESS|SCOPE)$/.test(rawCode);
  const errCode = knownCode ? rawCode : '';
  const rawId = error?.requestId || error?.requestID || details.match(/\brequest\s*id\s*[:=]\s*([\w-]+)/i)?.[1];
  const requestId = typeof rawId === 'string' && /^(?:[a-f0-9]{16,64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(rawId) ? rawId : '';
  return {
    at: new Date().toISOString(), action, functionName: config.functionName, envId: config.envId,
    sourceSha: config.sourceSha || '', origin, kind, errCode, errMsg, requestId,
  };
}

function retainFirstCloudFailure(diagnostic) {
  if (!firstCloudFailure) {
    firstCloudFailure = diagnostic;
    console.warn('senche.cloud.firstFailure', { ...firstCloudFailure });
  }
}

async function invoke(action, args, beforeSend) {
  const status = cloudbase.initialize();
  if (status.state !== 'initialized') throw new Error(status.message);
  let response;
  beforeSend?.();
  try {
    const data = { action, args };
    if (session && !action.startsWith('auth.')) data.access_token = session.access_token;
    if (config.sourceSha) data.sourceSha = config.sourceSha;
    response = await wx.cloud.callFunction({ name: config.functionName, config: { env: config.envId }, data });
  } catch (error) {
    const diagnostic = describeFailure(action, error, 'sdk');
    retainFirstCloudFailure(diagnostic);
    const message = diagnostic.kind === 'function-not-found'
      ? '仓库云函数尚未部署，请联系管理员'
      : '无法连接云仓库，请检查网络后重试';
    throw Object.assign(new Error(message), { diagnostic });
  }
  const result = response?.result;
  if (!result || !result.ok) {
    const rejected = result?.ok === false;
    const error = new Error((result && result.message) || '云仓库返回异常');
    error.code = result && result.code;
    error.status = result?.status;
    // 限流回包带冷却秒数：页面按它提示还要等多久，不自己估算
    if (Number.isFinite(result?.retryAfterSeconds)) error.retryAfterSeconds = result.retryAfterSeconds;
    error.diagnostic = describeFailure(action, {
      code: error.code, requestId: response?.requestID || response?.requestId,
    }, rejected ? 'business' : 'protocol');
    if (!rejected || ['TARGET', 'SIGNING', 'SETUP', 'UNAVAILABLE'].includes(error.code)) {
      retainFirstCloudFailure(error.diagnostic);
    }
    throw error;
  }
  return result.data;
}

let demoCheck;
async function checkDemoRelease() {
  if (config.sourceSha) {
    demoCheck ||= invoke('checkRelease', []).then((actual) => {
      if (!actual || ['appId', 'envId', 'functionName', 'collection', 'document', 'imageDirectory', 'sourceSha']
        .some((key) => actual[key] !== config[key])) {
        const diagnostic = describeFailure('checkRelease', { code: 'TARGET' }, 'protocol');
        retainFirstCloudFailure(diagnostic);
        throw Object.assign(new Error('演示仓库版本或云端目标不一致，请联系管理员'), { diagnostic });
      }
      return actual;
    }).catch((error) => {
      demoCheck = undefined;
      throw error;
    });
    return demoCheck;
  }
}

async function call(action, args = [], beforeSend) {
  const page = activePage();
  const lookup = page?.scanIntent;
  await checkDemoRelease();
  try {
    if (authEnabled && !action.startsWith('auth.')) {
      if (signingIn) await signingIn;
      if (!session && !gateReason) await startSession();
      if (!session) throw Object.assign(new Error('请先完成登录'), { code: gateReason || 'PHONE_REQUIRED' });
      if (session.expiresAt <= Date.now()) await startSession();
    }
    return await invoke(action, args, beforeSend);
  } catch (error) {
    if (authEnabled && error.status === 401) openGate(error.code || 'PHONE_REQUIRED');
    else showAdmission(page, action, error, lookup);
    throw error;
  }
}

const api = { isCloud: true, startSession, bindSession: code => signIn(code), hasPerm,
  authReason: () => gateReason, sessionReady: () => Boolean(session), usesRbac: () => authEnabled };
[
  'issueWebLogin', 'joinStatus', 'getMembershipAdmin', 'setNumberPrefix', 'setPresentationMode', 'setSensitiveLock', 'applyMembership', 'createInvite', 'revokeInvite',
  'reviewMembership', 'setMemberActive', 'assignMemberDuty', 'loginPhone', 'getSnapshot', 'getSample', 'resolveCode', 'saveSample', 'deleteSample',
  'shipSample', 'receiveSamples', 'receiptResult', 'disposeUnits', 'openException', 'addExceptionNote', 'addSampleNote',
  'receiveLateArrival', 'shelveLateUnit', 'correctLateUnit', 'resolveException', 'openUnclaimedParcel', 'linkParcelException', 'addUser', 'handoverUser', 'logScan', 'recordCameraScan', 'maintainCategory', 'maintainShelf', 'getOrCreateSampleQr', 'queryTracking',
  'getSampleSheet',
  'getCreateRequestResult', 'sealCreateRequest', 'reviewCreate', 'previewSampleExport', 'exportSamplesXlsx',
].forEach((action) => { api[action] = (...args) => call(action, args); });
api.flowRequest = (action, input) => call(action, [input]);
api.scanWarehouseCode = async (code, presentation) => {
  if (!authEnabled || !/^SENCHE:SQ1:[a-f0-9]{32}$/.test(code)) return api.resolveCode(code);
  const resolved = await api.flowRequest('qrcode.resolve', {code, mode: presentation ? 'presentation' : 'normal'});
  if (!resolved.available) return { kind:'blocked', message:resolved.message };
  return {kind:'sample',sampleId:resolved.sample.id,presentation:Boolean(presentation)};
};
api.draftOwner = () => session?.user?.id ? [config.envId, config.functionName, session.user.id].join('/') : '';
api.getWorkflowDatasetRows = (sampleId) => call('workflow.getDatasetRows', [{ sampleId }]);
api.getWorkflowRuntime = (sampleId) => call('workflow.getRuntime', [{ sampleId }]);
api.completeWorkflow = (input) => call('workflow.complete', [input]);
api.getWorkflowProgress = (sampleId) => call('workflow.getProgress', [{ sampleId }]);
api.getOnsiteRuntime = (sampleId) => call('onsite.getRuntime', [{ sampleId }]);
api.applyOnsiteAction = (input) => call('onsite.apply', [input]);
api.getOnsiteActionResult = (input) => call('onsite.getResult', [input]);
api.getFirstCloudFailure = () => firstCloudFailure && { ...firstCloudFailure };

async function uploadDirectPhoto(filePath, submission, beforeSend) {
  const args = [submission.requestId, submission.sampleId, submission.scope];
  const grant = await call('reserveSamplePhoto', args, beforeSend);
  if (typeof grant?.cloudPath !== 'string' || typeof grant.fileId !== 'string' ||
      !grant.cloudPath.startsWith(config.imageDirectory + 'incoming/' + submission.scope.accountId + '/') ||
      !grant.fileId.startsWith('cloud://' + config.envId + '.') ||
      !grant.fileId.endsWith('/' + grant.cloudPath)) {
    const diagnostic = describeFailure('reserveSamplePhoto', {}, 'protocol');
    throw Object.assign(new Error('图片上传目标未通过校验'), { diagnostic });
  }
  beforeSend?.();
  let uploaded;
  try {
    uploaded = await wx.cloud.uploadFile({ cloudPath: grant.cloudPath, filePath, config: { env: config.envId } });
  } catch (error) {
    const diagnostic = describeFailure('uploadFile', error, 'sdk');
    retainFirstCloudFailure(diagnostic);
    throw Object.assign(new Error('图片上传失败，请重试'), { diagnostic });
  }
  if (uploaded?.fileID !== grant.fileId) {
    const diagnostic = describeFailure('uploadFile', {}, 'protocol');
    throw Object.assign(new Error('图片存储目标未通过校验'), { diagnostic });
  }
  return call('finalizeSamplePhoto', [...args, uploaded.fileID], beforeSend);
}

api.uploadSheet = async (change, requestId, sampleId, scope) => {
  const data = await new Promise((resolve, reject) => wx.getFileSystemManager().readFile({
    filePath: change.path, encoding: 'base64', success: (r) => resolve(r.data), fail: reject,
  }));
  if (typeof data !== 'string' || data.length > 699052) throw new Error('信息表须在 512 KiB 以内');
  return call('uploadSampleSheet', [change.name, data, requestId, sampleId || '', scope]);
};
api.uploadImages = async (paths, uploaded, beforeSend, getCanvas, submission) => {
  const files = [];
  if (paths.every((path) => path.startsWith('cloud://'))) return paths.slice();
  const direct = (await checkDemoRelease())?.directPhotoUpload === true;
  for (const path of paths) {
    if (path.startsWith('cloud://')) { files.push(path); continue; }
    const cacheKey = direct ? JSON.stringify([submission.requestId, path]) : path;
    if (uploaded.has(cacheKey)) { files.push(uploaded.get(cacheKey)); continue; }
    let photo;
    try {
      photo = await preparePhoto(path, getCanvas, beforeSend, direct);
    } catch (error) {
      const diagnostic = error?.photoCode
        ? describeFailure('prepareImage', { errCode: error.errCode ?? error.photoCode }, 'local')
        : describeFailure('readImage', error, 'local');
      const message = error?.photoCode ? error.message : '无法读取本机图片，请重新选择这张照片';
      throw Object.assign(new Error(message), { diagnostic });
    }
    const result = direct ? await uploadDirectPhoto(photo, submission, beforeSend)
      : await call('uploadImage', [photo], beforeSend);
    beforeSend?.();
    const fileId = result?.fileId;
    if (typeof fileId !== 'string' || !fileId.startsWith('cloud://')) {
      const diagnostic = describeFailure(direct ? 'finalizeSamplePhoto' : 'uploadImage', {}, 'protocol');
      throw Object.assign(new Error('云仓库未返回有效的图片编号'), { diagnostic });
    }
    uploaded.set(cacheKey, fileId);
    files.push(fileId);
  }
  return files;
};

async function draftOwner(expected) {
  const { user, workspace } = await api.getSnapshot();
  if (expected) {
    const workspaceChanged = (expected.workspace || workspace) &&
      !sameScope(pendingScope(expected.workspace), pendingScope(workspace));
    if (expected.user?.id !== user.id || workspaceChanged) {
      throw Object.assign(new Error('当前账号或工作区已变化，请重新打开填报页'), { code: 'SCOPE' });
    }
  }
  return { key: draftKey(user.id, expected?.draftTypeId), user };
}
function draftKey(userId, typeId) {
  const scope = config.sourceSha ? [config.envId, config.functionName, config.document].join('.') : config.envId;
  return 'senche.cloud.draft.' + scope + '.' + userId + (typeId ? '.batch.' + encodeURIComponent(typeId) : '');
}
function allowedDraft(form, user) {
  if (!form || (user.role === 'admin' && user.sensitiveView === true)) return form;
  const copy = { ...form };
  const formerlySensitive = Boolean(copy.sensitiveVisible || copy.cost || copy.contact || copy.sheet?.visibility === 'admin');
  delete copy.cost; delete copy.contact;
  if (copy.sensitiveVisible) copy.sensitiveVisible = false;
  if (copy.sheet?.visibility !== 'public') delete copy.sheet;
  if (formerlySensitive || copy.sheetChange?.visibility === 'public') delete copy.sheetChange;
  return copy;
}
api.getDraft = async (expected) => {
  const { key, user } = await draftOwner(expected);
  const original = wx.getStorageSync(key) || null;
  const projected = allowedDraft(original, user);
  if (original && JSON.stringify(original) !== JSON.stringify(projected)) wx.setStorageSync(key, projected);
  return projected;
};
// Retain unsent input even when the next network check fails. Reading it again
// still requires draftOwner to verify the current warehouse member.
api.cacheBatchDraft = (form, expected) => {
  if (!expected.user?.id || expected.workspace?.memberId !== expected.user.id) throw new Error('请重新确认提报身份');
  wx.setStorageSync(draftKey(expected.user.id, expected.draftTypeId), allowedDraft(form, expected.user));
};
api.saveDraft = async (form, expected) => {
  const { key, user } = await draftOwner(expected);
  wx.setStorageSync(key, allowedDraft(form, user));
};
api.clearDraft = async (expected) => {
  const { key } = await draftOwner(expected);
  try { wx.removeStorageSync(key); }
  catch { throw Object.assign(new Error('无法清理本机草稿'), { code: 'DRAFT_STORAGE' }); }
};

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
    draftTypeId: entry.draftTypeId || '', v: entry.v, requestId: entry.requestId, fields: entry.fields || {}, scope: entry.scope || null,
    intent: entry.intent || '', review: entry.review || '',
    submittedAsBuyer: entry.submittedAsBuyer === true,
    attempts: Number.isSafeInteger(entry.attempts) ? entry.attempts : 0,
    verifiable: Boolean(verifiable),
  };
}
// 离线只报告存在：只看索引、不读槽内容，不带原号，避免在错误账号下展示或操作他人请求
// 索引在写槽与清槽时同步维护，因此存在性不需要逐条打开记录也能回答；编辑页只读这条提示
api.readPendingMarker = () => {
  const prefix = `${PENDING_PREFIX}.${miniProgramId()}.${config.envId}.`;
  const count = pendingIndex().filter((key) => key.startsWith(prefix)).length;
  return { exists: count > 0, count };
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
api.savePendingCreate = ({ draftTypeId, workspace, requestId, intent, review, fields, submittedAsBuyer }) => {
  const scope = pendingScope(workspace);
  if (!scope) throw new Error('无法确认当前工作区，请重新进入页面后再提交');
  const key = pendingKey(scope);
  const existing = pendingEntry(wx.getStorageSync(key), scope);
  if (existing && existing.requestId !== requestId) throw new Error('上次寄样提交仍待核实，请先核对原编号');
  const nextIntent = intent || '';
  const nextReview = review || '';
  // 核对令牌也是冻结参数：同号换令牌等于把已发出的原号指向另一份核对结果
  const sameContent = Boolean(existing) &&
    JSON.stringify([existing.fields, existing.intent, existing.review]) === JSON.stringify([fields, nextIntent, nextReview]);
  // 原号一旦发出就冻结原参数：改内容、改意图或换核对令牌都必须先在服务端结束原号
  if (existing && !sameContent) throw new Error('原编号已发出但结果未知，修改前请先按原编号核对');
  const entry = {
    draftTypeId: draftTypeId || '', v: PENDING_VERSION, scope, requestId, intent: nextIntent, review: nextReview, fields,
    // 同一内容的重发累加次数：内容、意图与令牌都不变才算同一次重发，便于看出该号被发送过几次
    submittedAsBuyer: existing ? existing.submittedAsBuyer : submittedAsBuyer === true,
    attempts: sameContent ? existing.attempts + 1 : 1,
  };
  wx.setStorageSync(key, entry);
  rememberKey(key);
  return pendingEntry(entry, scope);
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
