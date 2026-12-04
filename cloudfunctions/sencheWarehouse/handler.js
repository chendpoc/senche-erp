const { createHash, createHmac, randomBytes, randomUUID } = require('node:crypto');
const { mayViewSensitive, sheetName, selectedCategory, categoryCatalog, createWarehouseApi, validateState, typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable, stripSensitiveResult, onsiteOperationId, onsitePhase } = require('./warehouse');
const { membershipAction, readActions, writeActions, verifiedPhoneKey, phoneAdmission, admitPhone, enrollDemoBuyer } = require('./membership');
const { createPhotoUpload } = require('./photo-upload');
const { handleOnsite, bindOnsite, boundCreateResult } = require('./onsite-runtime.ts');

const APP_ID = 'wxdbd4937796c689f8';
const DEFAULT_FUNCTION_NAME = 'sencheWarehouse';
const DEFAULT_COLLECTION = 'senche_warehouse';
const DEFAULT_DOCUMENT = 'main';
const DEFAULT_IMAGE_DIRECTORY = 'senche-warehouse/';
function configuredTarget(env = process.env) {
  return {
    functionName: env.SENCHE_WAREHOUSE_FUNCTION || DEFAULT_FUNCTION_NAME,
    collection: env.SENCHE_WAREHOUSE_COLLECTION || DEFAULT_COLLECTION,
    document: env.SENCHE_WAREHOUSE_DOCUMENT || DEFAULT_DOCUMENT,
  };
}
const { functionName: FUNCTION_NAME, collection: COLLECTION, document: DOCUMENT } = configuredTarget();
const ADMIN_URL = 'https://senche.space/mini';
const PHONE_ADMIN_ACTIONS = new Set(['listPhoneAllowlist', 'grantPhoneAccess', 'revokePhoneAccess']);
const WORKFLOW_ACTIONS = new Set(['workflow.getDraft', 'workflow.saveDraft', 'workflow.publish',
  'workflow.start', 'workflow.getInstance', 'workflow.getProgress', 'workflow.getRuntime', 'workflow.complete']);
const ONSITE_ACTIONS = new Set(['onsite.getRuntime', 'onsite.apply', 'onsite.getResult']);
const ONSITE_MANAGEMENT = new Set(['onsite.listReleases', 'onsite.saveDraft', 'onsite.publish', 'onsite.activate']);
const WEB_ACTIONS = new Set([...PHONE_ADMIN_ACTIONS, 'webDemoLogin', 'webLogin', 'webLogout', 'getMembershipAdmin', 'revokeInvite',
  'reviewMembership', 'setMemberActive', 'addUser', 'getSnapshot', 'getSample', 'saveSample', 'deleteSample',
  'maintainCategory', 'maintainShelf', 'getCreateRequestResult', 'sealCreateRequest', 'previewSampleExport', 'exportSamplesXlsx',
  ...WORKFLOW_ACTIONS, ...ONSITE_MANAGEMENT]);
const webDenied = () => ({ ok: false, code: 'WEB_SESSION', message: '网页登录已失效，请在小程序成员管理重新领取登录码' });
const CREATE_READ = 'getCreateRequestResult';
const CREATE_SEAL = 'sealCreateRequest';
const CREATE_REVIEW = 'reviewCreate';
const PHOTO_RESERVE = 'reserveSamplePhoto';
const PHOTO_FINALIZE = 'finalizeSamplePhoto';
// 发码按需补齐：有码即返回且不写库，缺码才在自己那一段 CAS 里提交
const SAMPLE_QR = 'getOrCreateSampleQr';
const TRACKING_QUERY = 'queryTracking';
const EXPORT_READ = 'previewSampleExport';
const EXPORT_FILE = 'exportSamplesXlsx';
const READS = new Set([EXPORT_READ, EXPORT_FILE, 'getSampleSheet', 'getSnapshot', 'getSample', 'resolveCode', 'getTarget', 'receiptResult', CREATE_READ, CREATE_REVIEW]);
// 封存、发码与物流查询列在 WRITES 只为通过动作白名单：三者自带 CAS 分支，不进入通用提交块
const WRITES = new Set([
  'saveSample', 'deleteSample', 'shipSample', 'receiveSamples', 'disposeUnits',
  'openException', 'addExceptionNote', 'addSampleNote', 'resolveException', 'openUnclaimedParcel',
  'linkParcelException', 'receiveLateArrival', 'shelveLateUnit', 'correctLateUnit', 'addUser', 'handoverUser', 'logScan', 'recordCameraScan', 'updateType', 'setPresentationMode', 'setSensitiveLock', 'setNumberPrefix', 'maintainCategory', 'maintainShelf', CREATE_SEAL, SAMPLE_QR, TRACKING_QUERY,
]);
const DETAIL_WRITE_ARITY = new Map([
  ['addSampleNote', 2], ['disposeUnits', 5], ['openException', 2], ['addExceptionNote', 2], ['resolveException', 2],
  ['receiveLateArrival', 2], ['shelveLateUnit', 3], ['correctLateUnit', 4],
]);
const memberKey = (openId) => createHash('sha256').update(openId).digest('hex');
const WORKSPACE_ID = createHash('sha256').update([FUNCTION_NAME, COLLECTION, DOCUMENT].join('/')).digest('hex').slice(0, 16);
const CREATE_PROTOCOL = 2;
// 候选核对令牌的签名密钥：生产环境必须配置；缺省派生值只在测试／隔离环境生效，其余环境关闭可信签发
const DERIVED_SIGNING_KEY = createHash('sha256')
  .update(['senche-create-review', APP_ID, FUNCTION_NAME, COLLECTION, DOCUMENT].join('/')).digest('hex');
const signingKeyFor = (env = process.env) => env.SENCHE_WAREHOUSE_SIGNING_KEY || DERIVED_SIGNING_KEY;
const signingTrusted = (env, envId) => Boolean(env.SENCHE_WAREHOUSE_SIGNING_KEY) ||
  /(^|[^a-z])(test|isolated)([^a-z]|$)/i.test(String(envId || ''));
// 兼容期旧入口开关：灰度结束后置 block 即可停写旧客户端建档，不用改代码重发
const legacyCreate = (env) => (env.SENCHE_LEGACY_CREATE || 'allow') !== 'block';
// 停写闸门：回滚窗口置 1 即同时挡住旧客户端与已打开的新页面建档；查询与封存照常，便于收敛原号
const createPaused = (env) => (env.SENCHE_CREATE_PAUSE || '') === '1';
const REQUEST_ID = /^[A-Za-z0-9-]{16,96}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SAMPLE_ID = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const WORKSPACE_ID_SHAPE = /^[0-9a-f]{16}$/;
const ACCOUNT_ID_SHAPE = /^[0-9a-f]{64}$/;
const MEMBER_ID_SHAPE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const SEAL_REASON = 'closedBeforeCommit';
const SEALED_STATE = { status: 'rejectedFinal', reason: SEAL_REASON };
const COMMITTED_KEYS = new Set(['status', 'digestVersion', 'digest', 'id']);
// 范围不匹配一律零写入：调用方手里的原号属于另一轮确认的账号或工作区
const SCOPE_ERROR = { ok: false, code: 'SCOPE', message: '当前账号或工作区已变化，请重新进入页面后核对原编号' };
// 首期为保守的设计限额，不是云端容量实测：单条、每成员、每仓库与整文档 384 KiB
const SEAL_LIMITS = { entryBytes: 256, memberEntries: 32, workspaceEntries: 128, payloadBytes: 384 * 1024 };
// 只放行白名单业务码；其余底层错误码（EPERM、TCB_* 等）一律折成 REJECTED，避免泄漏与误判恢复分支
const PASS_THROUGH_CODES = new Set(['RECEIPT_CONFLICT']);
const errorResult = (error) => ({
  ok: false,
  code: PASS_THROUGH_CODES.has(error && error.code) ? error.code : 'REJECTED',
  message: error instanceof TypeError
    ? '请求参数有误'
    : (error && typeof error.message === 'string' && error.message) || '请求未完成，请重试',
});
const validOpenId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{20,128}$/.test(value);
function flatText(value) {
  if (value === undefined || value === null) return '';
  return (typeof value === 'string' ? value : String(value)).trim();
}
const flatList = (value) => (Array.isArray(value) ? value.map(flatText) : []);
const flatName = (value) => flatText(value).replace(/\s+/g, ' ').toLowerCase();
const isDigest = (value) => typeof value === 'string' && DIGEST.test(value);
const isSampleId = (value) => typeof value === 'string' && SAMPLE_ID.test(value);

// 样品二维码：码面只有不透明令牌，映射留在服务端，与 state 并列放在仓库文档顶层
// 与人员邀请码分开命名空间；版本号进前缀，后续换算法不必回收已发出的纸签
const SAMPLE_QR_PREFIX = 'SENCHE:SQ1:';
const SAMPLE_QR_TOKEN = /^[0-9a-f]{32}$/;
const SAMPLE_QR_PAYLOAD = /^SENCHE:SQ1:[0-9a-f]{32}$/;
const SAMPLE_QR_NAMESPACE = /^SENCHE:SQ/i;
const sampleQrMap = (data) => (data.sampleQrTokens && typeof data.sampleQrTokens === 'object' &&
  !Array.isArray(data.sampleQrTokens) ? data.sampleQrTokens : null);
// 缺键才是「还没发码」：存在但形状不对的条目按未发码处理，重新签发而不是把坏值当令牌返回
function readSampleQr(data, sampleId) {
  const tokens = sampleQrMap(data);
  if (!tokens || !Object.hasOwn(tokens, sampleId)) return '';
  const token = tokens[sampleId];
  return typeof token === 'string' && SAMPLE_QR_TOKEN.test(token) ? token : '';
}
// 128 位随机数，提交前核对同仓唯一；样品编号被新记录复用时旧令牌在这里被覆盖，旧纸签不再指向新样品
function mintSampleQr(data, sampleId) {
  const tokens = sampleQrMap(data) || (data.sampleQrTokens = {});
  const used = new Set(Object.values(tokens));
  let token = '';
  do { token = randomBytes(16).toString('hex'); } while (used.has(token));
  tokens[sampleId] = token;
  return token;
}
const sampleQrPayload = (token) => (token ? SAMPLE_QR_PREFIX + token : '');
function sampleQrSampleId(data, payload) {
  const tokens = sampleQrMap(data);
  if (!tokens) return '';
  const token = payload.slice(SAMPLE_QR_PREFIX.length);
  for (const [sampleId, value] of Object.entries(tokens)) {
    if (value === token) return sampleId;
  }
  return '';
}
// 详情、发码与扫码共用同一条档案可见规则：归档只有管理员还能打开
const sampleOpen = (data, sampleId, member) => {
  const sample = data.state.samples.find((entry) => entry.id === sampleId);
  return sample && (!sample.deleted || member.role === 'admin') ? sample : null;
};

// 本轮确认的范围：工作区、成员与已验证账号三项都要匹配，缺项或坏形状都按不匹配处理
function readScope(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { id, memberId, accountId } = value;
  if (typeof id !== 'string' || !WORKSPACE_ID_SHAPE.test(id)) return null;
  if (typeof memberId !== 'string' || !MEMBER_ID_SHAPE.test(memberId)) return null;
  if (typeof accountId !== 'string' || !ACCOUNT_ID_SHAPE.test(accountId)) return null;
  return { id, memberId, accountId };
}
const sameScope = (expected, actual) => Boolean(expected && actual &&
  expected.id === actual.id && expected.memberId === actual.memberId && expected.accountId === actual.accountId);

// 建档请求记录只有三种合法形状：新版成功、旧版成功、封存；缺键与坏值必须区分，其余一律视为无法核实
function createEntryShape(entry) {
  if (entry === undefined) return 'absent';
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'corrupt';
  const keys = Object.keys(entry);
  if (entry.status === 'rejectedFinal') {
    return keys.sort().join(',') === 'reason,status' && entry.reason === SEAL_REASON ? 'sealed' : 'corrupt';
  }
  if (entry.status === 'committed') {
    // 只认当前支持的指纹版本；摘要与编号必须先确认原值是字符串，非字符串透传会被误认成成功
    return entry.digestVersion === CREATE_PROTOCOL && isDigest(entry.digest) && isSampleId(entry.id) &&
      keys.every((key) => COMMITTED_KEYS.has(key)) ? 'committed' : 'corrupt';
  }
  if ('status' in entry) return 'corrupt';
  return keys.sort().join(',') === 'digest,id' && isDigest(entry.digest) && isSampleId(entry.id) ? 'legacy' : 'corrupt';
}

// 缺键才是「没有记录」；已存在但取值为 null 的坏条目必须报无法核实，不得被当成空位覆盖
function storedEntry(store, key) {
  return  Object.hasOwn(store, key) ? store[key] : undefined;
}

function sampleOpenable(data, userId, id) {
  const sample = data.state.samples.find((entry) => entry.id === id);
  const user = data.state.users.find((entry) => entry.id === userId);
  return Boolean(sample && user && (!sample.deleted || user.role === 'admin'));
}

// 只读查询与封存共用同一判定：终态优先，残缺条目报无法核实而不是当成未提交
function createRequestState(data, userId, requestId) {
  const entry = storedEntry(data.createRequests || {}, `${userId}:${requestId}`);
  const shape = createEntryShape(entry);
  if (shape === 'sealed') return { status: 'rejectedFinal', reason: SEAL_REASON };
  if (shape === 'committed' || shape === 'legacy') {
    return { status: 'committed', id: entry.id, canOpen: sampleOpenable(data, userId, entry.id) };
  }
  if (shape === 'corrupt') return { status: 'pending', reason: 'unverifiable' };
  return { status: 'pending' };
}

// 完整 UTF-8 序列化的键与值，含 JSON 引号和冒号分隔符
function sealEntryBytes(key, entry) {
  return Buffer.byteLength(`${JSON.stringify(key)}:${JSON.stringify(entry)}`, 'utf8');
}

// 额度按累积保留条目计：用户已看到封存也不释放名额，旧号仍须永久拒绝
function sealQuota(data, userId, key) {
  const sealed = Object.keys(data.createRequests || {})
    .filter((entryKey) => createEntryShape(data.createRequests[entryKey]) === 'sealed');
  if (sealEntryBytes(key, { status: 'rejectedFinal', reason: SEAL_REASON }) > SEAL_LIMITS.entryBytes) return 'entry';
  if (sealed.filter((entryKey) => entryKey.startsWith(`${userId}:`)).length >= SEAL_LIMITS.memberEntries) return 'member';
  if (sealed.length >= SEAL_LIMITS.workspaceEntries) return 'workspace';
  return '';
}

const CREATE_FIELDS = ['typeId', 'name', 'brand', 'category', 'spec', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'];
const ADMIN_FIELDS = ['cost', 'contact'];
// 稳定字段序、类型和缺省值：同内容不同书写顺序或库存动态数变化不会造成伪冲突
function canonicalCreate(fields, intent, admin) {
  const source = fields || {};
  const normalized = {};
  for (const field of (admin ? CREATE_FIELDS.concat(ADMIN_FIELDS) : CREATE_FIELDS)) {
    if (field === 'quantity') {
      const quantity = Number(source[field]);
      normalized[field] = Number.isFinite(quantity) ? quantity : flatText(source[field]);
    } else if (field === 'category' || field === 'images') {
      normalized[field] = flatList(source[field]);
    } else normalized[field] = flatText(source[field]);
  }
  if (source.deliveryMode && source.deliveryMode !== 'courier') normalized.deliveryMode = source.deliveryMode;
  if (source.categoryId) normalized.categoryId = source.categoryId;
  // 只对实际图片的分组签名；无分组时保留既有请求的原始摘要。
  if (Array.isArray(source.photoKinds) && source.photoKinds.some(Boolean)) {
    normalized.photoKinds = source.photoKinds;
  }
  // 核对令牌是易变的签发凭证，不进内容指纹：否则同号重放会因令牌刷新被误判成「已用于其他内容」
  if (source.sheetChange) {
    const { op, name, fileId, visibility } = source.sheetChange;
    normalized.sheetChange = { op, name, fileId, visibility };
  }
  return { v: 2, intent: intent.intent, fields: normalized };
}

// 意图必须放在 args[0] 之外：旧摘要只对 args[0] 取摘要，旧成功记录才可按原字段回放
function readCreateIntent(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.intent !== 'useExisting' && value.intent !== 'createNew') return false;
  const review = value.review === undefined || value.review === null ? '' : value.review;
  if (typeof review !== 'string' || (review && !DIGEST.test(review))) return false;
  return { intent: value.intent, review, scope: readScope(value.scope) };
}

// 候选与选用资格在同一份 state、同一 revision 内按共享权限判定；可用件只计已上架且可交付的单件
function createCandidates(state, fields, viewer) {
  const name = flatName(fields.name);
  if (!name) return [];
  const selection = selectedCategory(categoryCatalog(state), fields);
  const category = selection ? selection.path.join(' / ') : (Array.isArray(fields.category) ? fields.category.join(' / ') : '');
  return state.types
    // 只列有共享依据的档案：因历史寄样获得的查阅资格不能变成他人的新选资格
    .filter((type) => typeShared(state, type, viewer) && flatName(type.name) === name)
    .map((type) => ({
      id: type.id, name: type.name, code: type.code, spec: type.spec || '',
      category: typeCategory(state, type), archived: Boolean(type.archived),
      selectable: typeSelectable(state, type, viewer),
      availableQuantity: state.units.filter((unit) => unit.typeId === type.id && unit.status === 'stored').length,
    }))
    .filter((row) => !row.category || !category || row.category === category)
    .sort((a, b) => (a.id < b.id ? -1 : (a.id > b.id ? 1 : 0)));
}

// 规范化后的新建档案资料：只含辨认字段，不含库存动态数与申报件数
function profileDigest(fields) {
  return createHash('sha256').update(JSON.stringify({
    v: CREATE_PROTOCOL, name: flatName(fields.name), category: flatList(fields.category),
    spec: flatName(fields.spec), brand: flatName(fields.brand),
  })).digest('hex');
}

// 只绑定身份与辨认字段（名字、分类、编号、规格、可选资格），不含库存动态数
function reviewDigest(candidates) {
  return createHash('sha256')
    .update(JSON.stringify({ v: CREATE_PROTOCOL, rows: candidates.map((row) => [row.id, row.name, row.category, row.code, row.spec, row.selectable]) }))
    .digest('hex');
}

// 服务端签名令牌：绑定会员与原号、本次规范化档案资料与当次有权候选快照
function reviewToken(createKey, fields, candidates, key) {
  return createHmac('sha256', key)
    .update(JSON.stringify({ v: CREATE_PROTOCOL, key: createKey, profile: profileDigest(fields), rows: reviewDigest(candidates) }))
    .digest('hex');
}

// 建档前置判定：原号终态优先，其次意图形状，最后新提交的授权、字段与候选；本函数不写库、不推 revision
function preflightCreate({ data, userId, fields, intent, requestId, env, envId }) {
  const previous = storedEntry(data.createRequests || {}, `${userId}:${requestId}`);
  const shape = createEntryShape(previous);
  const legacyDigest = createHash('sha256').update(JSON.stringify(fields || {})).digest('hex');
  const creator = data.state.users.find((entry) => entry.id === userId);
  const contentDigest = (value, sensitive = mayViewSensitive(data.state, creator)) => createHash('sha256')
    .update(JSON.stringify(canonicalCreate(fields, value, sensitive))).digest('hex');
  if (shape === 'sealed') return { sealed: true };
  if (shape === 'corrupt') return { error: { code: 'CONFLICT', message: '该建档请求的原记录无法核实，请联系管理员' } };
  if (shape === 'committed' || shape === 'legacy') {
    // 意图形状不影响已成功的原号：先报告终态，无法比对内容时才拒绝并引导按原号查询
    const expected = shape === 'legacy' ? legacyDigest : (intent ? contentDigest(intent) : '');
    // A masking change after commit cannot invalidate the caller's original content receipt.
    const priorProjection = shape === 'committed' && intent && contentDigest(intent, !mayViewSensitive(data.state, creator));
    if (!expected || (previous.digest !== expected && previous.digest !== priorProjection)) {
      return { error: { code: 'CONFLICT', message: '这次建档请求已用于其他内容，请按原编号查询结果' } };
    }
    if (!intent) return { terminal: { id: previous.id } };
    return { terminal: { status: 'committed', id: previous.id, canOpen: sampleOpenable(data, userId, previous.id) } };
  }
  if (intent === false) return { error: { code: 'ACTION', message: '建档意图无效' } };
  if (!intent) {
    // 旧客户端仍可显式选用已有档案，但不再允许空 typeId 隐式新建；兼容期可用开关停写旧入口
    if (!legacyCreate(env) || !flatText(fields.typeId)) {
      return { error: { code: 'REJECTED', message: '请升级小程序后再提交：新建规格档案前需核对同名候选' } };
    }
    return { digest: legacyDigest };
  }
  if (intent.intent === 'useExisting') {
    const typeId = flatText(fields.typeId);
    if (!typeId) return { error: { code: 'REJECTED', message: '请选择有效的规格档案' } };
    const type = data.state.types.find((entry) => entry.id === typeId);
    // 无权档案与不存在的档案同一提示：不得借错误文案暴露他人私有档案
    if (!type || !typeVisible(data.state, type, creator)) {
      return { error: { code: 'REJECTED', message: '请选择有效的规格档案' } };
    }
    if (!typeSelectable(data.state, type, creator)) {
      return { error: { code: 'REJECTED', message: '该规格档案已归档，不能用于新寄样' } };
    }
    return { digest: contentDigest(intent) };
  }
  if (flatText(fields.typeId)) return { error: { code: 'REJECTED', message: '新建规格档案不能同时选用已有档案' } };
  if (!flatText(fields.spec)) return { error: { code: 'REJECTED', message: '请填写可辨认规格' } };
  // 缺签名密钥时令牌不可信：关闭新建建档，而不是用可推导的缺省密钥签发
  if (!signingTrusted(env, envId)) return { error: { code: 'SIGNING', message: '云函数未配置签名密钥，已暂停新建规格档案，请联系管理员' } };
  const candidates = createCandidates(data.state, fields, creator);
  const token = candidates.length ? reviewToken(`${userId}:${requestId}`, fields, candidates, signingKeyFor(env)) : '';
  // 令牌绑定了本次资料与当次候选：候选新增、消失、归档或资料变化（含清空）都必须重新核对
  if (intent.review !== token) {
    return { review: { status: 'needsReview', reason: intent.review ? 'candidatesChanged' : 'candidatesFound', candidates, reviewToken: token } };
  }
  return { digest: contentDigest(intent) };
}

// 预核：用真实保存事务跑一次校验但丢弃结果（transaction 内部自行克隆状态，真实状态不被改写），只回报错误
async function dryRunCreate(data, fields) {
  const api = createWarehouseApi(() => data.state, () => {});
  try {
    await api.saveSample(fields, '');
    return null;
  } catch (error) {
    return errorResult(error);
  }
}

function emptyWarehouse(openId, adminName) {
  return {
    members: { [memberKey(openId)]: 'admin' },
    createRequests: {},
    state: {
      version: 1.4, sequence: 100, logSequence: 0, userId: 'admin',
      users: [{ id: 'admin', name: adminName, role: 'admin', department: '样品间', active: true }],
      shelves: [{ id: 'shelf-a', name: 'A-01', area: '样品间', code: 'SHELF-A-01' }],
      samples: [], types: [], parcels: [], receipts: [], units: [], exceptions: [], logs: [], commands: {},
    },
  };
}

function imagePath(openId, directory) {
  return directory + memberKey(openId) + '/';
}

function checkImages(fields, id, state, inImageScope, acceptsNew) {
  if (!fields || fields.images === undefined) return;
  const previous = state.samples.find((sample) => sample.id === id);
  const existing = (previous && previous.images) || [];
  if (!Array.isArray(fields.images) || fields.images.length > 9 || fields.images.some((file) =>
    typeof file !== 'string' || !inImageScope(file) || (!existing.includes(file) && !acceptsNew(file)))) {
    throw new Error('请重新上传有效的样品图片');
  }
}

function actualTarget(context) {
  return { functionName: FUNCTION_NAME, envId: context.ENV || '', collection: COLLECTION, document: DOCUMENT };
}

function createHandler({ read, commit, upload, download, temporaryUrls, filePrefix, getPhoneNumber, phoneSecret,
  imageDirectory = DEFAULT_IMAGE_DIRECTORY, demoRelease, allowLegacyEnrollment = false,
  tracking = null, http = null, quotaStore = null, exportService = null, exportJournal = null, workflow = null, onsite = null,
  publishOnsite = null,
  report = () => {}, target = actualTarget, env = process.env }) {
  if (!/^(?:[a-zA-Z0-9_-]+\/)+$/.test(imageDirectory)) throw new Error('Invalid warehouse image directory');
  const workspaceId = demoRelease
    ? memberKey(JSON.stringify([APP_ID, demoRelease.envId, demoRelease.functionName, demoRelease.collection, demoRelease.document])).slice(0, 16)
    : WORKSPACE_ID;
  // Reuse the dedicated demo secret with a separate key namespace; never fall back to a public key in the demo.
  const createEnv = demoRelease && !env.SENCHE_WAREHOUSE_SIGNING_KEY && phoneSecret
    ? { ...env, SENCHE_WAREHOUSE_SIGNING_KEY: createHmac('sha256', phoneSecret).update('senche-demo-create-review:' + workspaceId).digest('hex') }
    : env;
  const demoPrefix = demoRelease && `cloud://${demoRelease.envId}.`;
  const validStorage = !demoRelease || (
    typeof filePrefix === 'string' && filePrefix.startsWith(demoPrefix) &&
    /^[a-z0-9-]+\/$/.test(filePrefix.slice(demoPrefix.length))
  );
  const photoKey = demoRelease && createEnv.SENCHE_WAREHOUSE_SIGNING_KEY;
  const photoUpload = validStorage && photoKey && createPhotoUpload({
    filePrefix, directory: imageDirectory, key: photoKey, download, upload,
  });
  const sheetKey = createEnv.SENCHE_WAREHOUSE_SIGNING_KEY || phoneSecret;
  const sheetTicket = (owner, ownerScope, fileId, name) => createHmac('sha256', sheetKey)
    .update(JSON.stringify(['sheet-v1', workspaceId, owner, ownerScope, fileId, name])).digest('hex');
  const directPhotoUpload = Boolean(photoUpload && typeof download === 'function' && typeof upload === 'function' &&
    env.SENCHE_DEMO_DIRECT_UPLOAD === '1');
  const inImageScope = (file) => {
    if (!demoRelease) return true;
    const root = filePrefix + imageDirectory;
    return typeof file === 'string' && file.startsWith(root) &&
      !file.startsWith(root + 'incoming/') &&
      /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-zA-Z0-9]+$/.test(file.slice(root.length));
  };
  async function addThumbnails(snapshot, envId) {
    const rows = [...snapshot.samples, ...snapshot.archivedSamples];
    const bucketPrefix = `cloud://${envId}.`;
    const canSign = envId && typeof temporaryUrls === 'function' && typeof filePrefix === 'string' &&
      filePrefix.startsWith(bucketPrefix) && /^[a-z0-9-]+\/$/.test(filePrefix.slice(bucketPrefix.length));
    const root = filePrefix + imageDirectory;
    const allowedPath = /^[a-f0-9]{64}\/(?:[a-f0-9-]{36}|direct\/[a-f0-9]{64}-[a-f0-9]{64})\.(?:jpg|png)$/;
    const signed = new Map();
    for (const row of rows) {
      row.thumbnailUrl = '';
      const file = row.images?.[0];
      if (canSign && typeof file === 'string' && file.startsWith(root) && allowedPath.test(file.slice(root.length))) {
        signed.set(file, '');
      }
    }
    // 微信云存储一次最多换取 50 个链接。单批失败时，其他批次和仓库列表仍可用。
    const files = [...signed.keys()];
    for (let offset = 0; offset < files.length; offset += 50) {
      const batch = files.slice(offset, offset + 50);
      try {
        const urls = await temporaryUrls(batch);
        batch.forEach((file, index) => { if (urls[index]) signed.set(file, urls[index]); });
      } catch (error) {
        report('thumbnail_urls', error);
      }
    }
    for (const row of rows) row.thumbnailUrl = signed.get(row.images?.[0]) || '';
  }
  // 物流查询的接线点：适配层、出站传输与配置从外部注入。缺任一项按「服务未开通」处理，
  // 不猜默认值也不出站；凭据只从云函数进程环境变量读，客户端拿不到。
  const trackingConfig = () => (tracking && typeof tracking.readTrackingConfig === 'function'
    ? tracking.readTrackingConfig(env) : null);
  const trackingReport = (stage, fields) => {
    try { report(stage, fields); } catch { /* 诊断写入失败不影响查询结果 */ }
  };
  // 物流查询的判定：鉴权、可见范围、运单与票标识。出站前判定一次，回包前再用最新文档判定一次，
  // 两处共用同一份规则，避免「前置通过、回包时已失权」这类时序各写一套。
  const dedicatedDemo = demoRelease?.functionName === 'sencheWarehouseDemo';
  function nativeAdmission(data, identity, member) {
    if (!dedicatedDemo) return phoneAdmission(data, identity, member);
    if (member?.active === true && data.members[identity] === member.id &&
      (member.role === 'admin' || member.role === 'buyer')) return null;
    return { ok: false, code: 'MEMBERSHIP', message: '此微信尚未登记为启用的演示仓成员，请联系仓库管理员。' };
  }

  function trackingTarget(data, identity, sampleId) {
    const userId = data.members[identity];
    const member = data.state.users.find((entry) => entry.id === userId);
    const denied = nativeAdmission(data, identity, member);
    if (denied) return { error: denied };
    // 与详情页同一可见规则：归档件只有管理员还能打开，不存在与无权同一文案
    const sample = sampleOpen(data, sampleId, member);
    if (!sample) return { error: { ok: false, code: 'REJECTED', message: '样品已归档或不存在' } };
    // 寄样物流沿用详情页「寄样物流」标签的判定：只有管理员与寄样人自己看得到运单
    const visible = member.role === 'admin' || (!sample.handoverPending && sample.ownerId === member.id);
    if (!visible) return { error: { ok: false, code: 'REJECTED', message: '仅寄样人或管理员可查询该票物流' } };
    const carrier = flatText(sample.carrier);
    const trackingNo = flatText(sample.trackingNo).replace(/\s/g, '').toUpperCase();
    if (!trackingNo) {
      return { error: { ok: false, code: 'NO_TRACKING', message: tracking ? tracking.MESSAGES.NO_TRACKING : '未填写运单号' } };
    }
    // 同一包裹的两个样品共用一张票，所以租约按包裹而不是按样品
    return { carrier, trackingNo, ticket: flatText(sample.parcelId) || carrier + '|' + trackingNo, userId };
  }
  // 客户端只看到白名单业务码与固定文案：供应商原始报文、原始原因不进回包。
  async function runTrackingQuery(config, carrier, trackingNo) {
    try {
      const query = tracking.createTrackingService({ config, http, report: trackingReport });
      const result = await query({ carrier, trackingNo });
      return { ok: true, data: { ...result, statusLabel: tracking.LABELS[result.status] || tracking.LABELS.unknown } };
    } catch (error) {
      const code = (error && tracking.CODES[error.code]) || 'UPSTREAM_ERROR';
      return { ok: false, code, message: tracking.MESSAGES[code], requestId: (error && error.requestId) || '' };
    }
  }
  return async function handle(event, context, web) {
    const { OPENID, APPID } = context;
    if (!web && (APPID !== APP_ID || !validOpenId(OPENID))) {
      return { ok: false, code: 'IDENTITY', message: '微信身份校验失败' };
    }
    const { action, args = [] } = event || {};
    const webEnabled = (env.SENCHE_ADMIN_URL ?? (demoRelease?.functionName === 'sencheWarehouseDemo' ? ADMIN_URL : '')) === ADMIN_URL;
    const demoLogin = web && action === 'webDemoLogin';
    const loginDenied = () => ({ ok: false, code: 'WEB_PASSWORD', message: '演示密码不正确或演示登录已关闭' });
    if (demoLogin && (!web.demoPassword || typeof web.credential !== 'string' || !web.credential.length || web.credential.length > 128)) return loginDenied();
    if (web && (!webEnabled || !WEB_ACTIONS.has(action) || !Array.isArray(args) ||
        (!demoLogin && (typeof web.credential !== 'string' || !/^[a-f0-9]{32,64}$/.test(web.credential))))) return webDenied();
    if (demoRelease) {
      const actual = target(context);
      if (!validStorage || event?.sourceSha !== demoRelease.sourceSha ||
        ['appId', 'envId', 'functionName', 'collection', 'document', 'imageDirectory', 'sourceSha']
          .some((key) => actual[key] !== demoRelease[key])) {
        return { ok: false, code: 'TARGET', message: '演示仓库版本或云端目标不一致，请联系管理员' };
      }
      // Native identity is sufficient for a release check; no membership or warehouse data is returned.
      if (!web && action === 'checkRelease') {
        return { ok: true, data: directPhotoUpload ? { ...actual, directPhotoUpload: true } : actual };
      }
    }
    if (action === 'identity' && allowLegacyEnrollment) return { ok: true, data: OPENID };
    const stagingPhoto = action === PHOTO_RESERVE || action === PHOTO_FINALIZE;
    if ((!READS.has(action) && !WRITES.has(action) && !readActions.has(action) && !writeActions.has(action) && !WORKFLOW_ACTIONS.has(action)
      && !ONSITE_ACTIONS.has(action) && !(web && ONSITE_MANAGEMENT.has(action))
      && !(web && (demoLogin || ['webLogin', 'webLogout'].includes(action) || PHONE_ADMIN_ACTIONS.has(action))) && !(webEnabled && action === 'issueWebLogin' && !web)
      && action !== 'uploadImage' && action !== 'uploadSampleSheet' && !stagingPhoto) || !Array.isArray(args)) {
      return { ok: false, code: 'ACTION', message: '不支持此操作' };
    }
    if (['addUser', 'handoverUser'].includes(action) && !allowLegacyEnrollment && !(web && action === 'addUser')) {
      return { ok: false, code: 'ACTION', message: '请通过人员管理办理' };
    }
    // 封存与发码的 CAS 重试耗尽必须回结构化待核实，不能落成通用错误通道
    let sealConflict = false;
    try {
      let phoneKey;
      const nativeIdentity = web ? null : memberKey(OPENID);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const doc = await read();
        if (!doc || !Number.isSafeInteger(doc.revision) || doc.revision < 0) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const initial = !doc.payload;
        if (initial && (web || action === 'issueWebLogin')) return webDenied();
        if (initial && dedicatedDemo) return { ok: false, code: 'SETUP', message: '演示仓尚未完成成员登记' };
        if (initial && (doc.revision !== 0 || doc.bootstrapOpenId !== OPENID)) {
          return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库，请联系管理员' };
        }
        // 引导账号也不能借新 action 隐式初始化：未配置就是 SETUP，不建 payload、不推 revision
        if (initial && (action === CREATE_READ || action === CREATE_SEAL || action === CREATE_REVIEW ||
            WORKFLOW_ACTIONS.has(action) || ONSITE_ACTIONS.has(action))) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const data = initial ? emptyWarehouse(OPENID, doc.bootstrapName || '仓库管理员') : JSON.parse(doc.payload);
        const webKey = web && memberKey(web.credential);
        const grant = web && data.webAccess?.[webKey];
        const demoSession = grant?.kind === 'demo';
        const demo = demoLogin || demoSession;
        const verifier = data.webDemoVerifier;
        if (demo && (!web.demoPassword || typeof verifier !== 'string')) return loginDenied();
        if (demoLogin && !await web.demoPassword.matches(web.credential, verifier)) return loginDenied();
        if (demoSession && (grant.expires <= Date.now() || grant.version !== memberKey(verifier) || !web.demoPassword.actions.has(action))) {
          return grant.expires <= Date.now() || grant.version !== memberKey(verifier) ? webDenied() :
            { ok: false, code: 'WEB_ROLE', message: '此操作需要微信管理员登录' };
        }
        if (web && !demo && (!grant || grant.expires <= Date.now() || grant.kind !== (action === 'webLogin' ? 'code' : 'session'))) return webDenied();
        const identity = demo ? memberKey('web-demo/' + workspaceId) : web ? grant.identity : nativeIdentity;
        if (dedicatedDemo && !web && !Object.hasOwn(data.members, identity) &&
            ['getSnapshot', 'getSample', 'resolveCode', 'joinStatus'].includes(action)) {
          enrollDemoBuyer(data, identity);
          validateState(data.state);
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload) > 384 * 1024) return { ok: false, code: 'CAPACITY', message: '仓库容量不足，请联系管理员' };
          if (!await commit(doc.revision, payload)) continue;
        }
        const userId = demo ? web.demoPassword.actorId : data.members[identity];
        const member = data.state.users.find(user => user.id === userId);
        if (demo && (!member?.active || member.role !== 'buyer' || Object.values(data.members).includes(userId))) return loginDenied();
        const phoneDenied = demo ? null : phoneAdmission(data, identity, member);
        const denied = web || action === 'issueWebLogin' ? phoneDenied : nativeAdmission(data, identity, member);
        if (!demo && (web || action === 'issueWebLogin') && (denied || member?.role !== 'admin')) return webDenied();
        if (demoLogin || ['issueWebLogin', 'webLogin', 'webLogout'].includes(action)) {
          const kind = action === 'issueWebLogin' ? 'code' : 'session';
          const token = randomBytes(kind === 'code' ? 16 : 32).toString('hex');
          const expires = Date.now() + (kind === 'code' ? 300000 : 3600000);
          data.webAccess ||= {};
          for (const [key, value] of Object.entries(data.webAccess)) {
            if ((demo ? key === webKey || (value.kind === 'demo' && value.version !== memberKey(verifier)) : value.identity === identity) || value.expires <= Date.now()) delete data.webAccess[key];
          }
          if (demoLogin && Object.values(data.webAccess).filter(item => item.kind === 'demo').length >= 100) {
            return { ok: false, code: 'CAPACITY', message: '演示会话已满，请稍后登录' };
          }
          if (action !== 'webLogout') data.webAccess[memberKey(token)] = demoLogin
            ? { kind: 'demo', actorId: userId, version: memberKey(verifier), expires } : { kind, identity, expires };
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload) > 384 * 1024) return { ok: false, code: 'CAPACITY', message: '仓库容量不足' };
          if (!await commit(doc.revision, payload)) continue;
          return { ok: true, data: action === 'webLogout' ? {} : { token, expires } };
        }
        if (web && (['maintainCategory', 'maintainShelf', 'deleteSample'].includes(action) || (action === 'saveSample' && args[1])) && web.revision !== doc.revision) {
          return { ok: false, code: 'STALE', message: '仓库已更新，请重新打开记录并核对后保存' };
        }
        if (action === 'joinStatus') {
          const statuses = { MEMBERSHIP: 'disabled', PHONE_REQUIRED: 'phoneRequired', PHONE_NOT_ALLOWED: 'notAllowed' };
          return { ok: true, data: { status: denied ? statuses[denied.code] : 'active', phoneVerified: !phoneDenied } };
        }
        if (action === 'loginPhone' && denied?.code !== 'MEMBERSHIP') {
          if (!phoneKey) {
            try {
              phoneKey = await verifiedPhoneKey({ code: args[0], secret: phoneSecret, getPhoneNumber });
            } catch {
              return { ok: false, code: 'PHONE_AUTH', message: '手机号验证未完成，请重新授权或联系管理员' };
            }
            // 兑换微信凭证期间可能发生撤权；后续判断须使用最新修订。
            continue;
          }
          if (!phoneDenied && data.people.phones[userId] === phoneKey) return { ok: true, data: { phoneVerified: true } };
          const result = admitPhone(data, identity, member, phoneKey);
          if (!result.ok) return result;
          validateState(data.state);
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload) > 384 * 1024) return { ok: false, code: 'CAPACITY', message: '仓库容量不足，请联系管理员' };
          if (!await commit(doc.revision, payload)) continue;
          return result;
        }
        if (denied) return denied;
        data.state.userId = userId;
        validateState(data.state);
        const writeScope = () => memberKey(JSON.stringify([target(context), APPID, identity, userId]));
        if (ONSITE_MANAGEMENT.has(action)) {
          if (!web || demo || member?.role !== 'admin') return webDenied();
          if (!publishOnsite) return { ok: false, code: 'ONSITE_SETUP', message: '现场流程发布尚未配置。' };
          if (args.length > 1) return { ok: false, code: 'ACTION', message: '发布参数无效。' };
          return await publishOnsite({ action, input: args[0], credential: web.credential, sourceSha: demoRelease?.sourceSha });
        }
        if (ONSITE_ACTIONS.has(action)) {
          if (args.length !== 1) return { ok: false, code: 'ACTION', message: '现场办理参数无效。' };
          const scope = writeScope();
          if (action !== 'onsite.getRuntime' && args[0]?.scope !== scope) return SCOPE_ERROR;
          const warehouse = createWarehouseApi(() => data.state, (next) => { data.state = next; });
          const result = await handleOnsite({ action, input: args[0], onsite, workspaceId, data, member, warehouse,
            operationFor: onsiteOperationId, phaseFor: onsitePhase,
            scope, revision: doc.revision, commit });
          if (result === null) continue;
          return result;
        }
        if (WORKFLOW_ACTIONS.has(action)) {
          const isAdmin = member?.role === 'admin';
          const isProgress = action === 'workflow.getProgress' || action === 'workflow.getRuntime';
          const design = action === 'workflow.getDraft' || action === 'workflow.saveDraft' || action === 'workflow.publish';
          if (design && !web) return { ok: false, code: 'WORKFLOW_ACCESS', message: '请在 Web 工作台设计和发布流程。' };
          if (demo || (!isAdmin && !isProgress && action !== 'workflow.complete')) {
            return { ok: false, code: 'WORKFLOW_ACCESS', message: '当前成员没有流程办理权限。' };
          }
          if (!design && data.state.samples.some(sample => sample.id === args[0]?.sampleId && sample.onsiteWorkflow)) {
            return isProgress ? { ok: true, data: null } : { ok: false, code: 'WORKFLOW_ACCESS', message: '该批次使用已绑定的现场流程。' };
          }
          if (!workflow) return { ok: false, code: 'WORKFLOW_SETUP', message: '流程服务尚未开通。' };
          if (args.length > 1) return { ok: false, code: 'ACTION', message: '流程参数无效。' };
          const sample = data.state.samples.find(row => !row.deleted && row.id === args[0]?.sampleId);
          const approvalSampleIds = new Set(sample && batchTypeReadable(data.state, sample, member) ? [sample.id] : []);
          const approvalCandidates = action === 'workflow.publish' ? new Set(data.state.users.filter(candidate =>
            Object.entries(data.members).some(([account, memberId]) => memberId === candidate.id &&
              !nativeAdmission(data, account, candidate))).map(candidate => candidate.id)) : undefined;
          return workflow(action, args[0], {
            workspaceId, actorId: userId, actorName: member.name, isAdmin, approvalSampleIds, approvalCandidates, warehouseRevision: doc.revision,
            sampleIds: new Set(sample && (isAdmin || sample.submitterId === userId) ? [sample.id] : []),
          });
        }
        if (web && PHONE_ADMIN_ACTIONS.has(action)) {
          const service = web.phoneAllowlist;
          if (action === 'listPhoneAllowlist') return { ok: true, data: service.listPhoneAllowlist(data) };
          let change;
          try {
            if (action === 'grantPhoneAccess' && (args.length === 1 || args.length === 2)) {
              change = service.grantPhoneAccess(data, args[0], phoneSecret, member, args[1]);
            } else if (action === 'revokePhoneAccess' && args.length === 1) {
              change = service.revokePhoneAccess(data, args[0], member);
            } else return { ok: false, code: 'ACTION', message: '请核对白名单操作参数' };
          } catch (error) { return errorResult(error); }
          if (change.changed) {
            const payload = JSON.stringify(data);
            if (action === 'grantPhoneAccess' && Buffer.byteLength(payload) > 384 * 1024) {
              return { ok: false, code: 'CAPACITY', message: '仓库容量不足，请联系管理员' };
            }
            if (!await commit(doc.revision, payload)) continue;
          }
          return { ok: true, data: change.entry };
        }
        // 本轮的确认范围：建档动作在写库前逐项比对工作区、成员与已验证账号
        const scope = { id: workspaceId, memberId: userId, accountId: identity };
        if (action === EXPORT_READ || action === EXPORT_FILE) {
          if (initial || member.role !== 'admin' || member.sampleExport !== true) {
            return { ok: false, code: 'EXPORT_ACCESS', message: '当前成员没有样品导出授权' };
          }
          if (!exportService) return { ok: false, code: 'EXPORT_SETUP', message: '台账导出组件未部署' };
          try {
            const projection = await createWarehouseApi(() => data.state, () => {}).getSnapshot();
            const output = await exportService.run({
              action, args, scope, snapshot: projection, revision: doc.revision, journal: exportJournal,
              warehouseName: demoRelease ? '样品演示仓' : '样品仓储',
              secret: createEnv.SENCHE_WAREHOUSE_SIGNING_KEY || phoneSecret,
              current: async () => {
                const latest = await read();
                if (!latest?.payload || latest.revision !== doc.revision) return false;
                const fresh = JSON.parse(latest.payload);
                const person = fresh.state.users.find((row) => row.id === fresh.members[identity]);
                if (web && !(fresh.webAccess?.[webKey]?.expires > Date.now())) return false;
                const currentDenied = web ? phoneAdmission(fresh, identity, person) : nativeAdmission(fresh, identity, person);
                return !currentDenied && person.id === member.id && person.role === 'admin' && person.sampleExport === true;
              },
            });
            return { ok: true, data: output };
          } catch (error) {
            if (['EXPORT_ACCESS','EXPORT_SETUP','EXPORT_QUERY','EXPORT_DATA','EXPORT_STALE','EXPORT_LIMIT','EXPORT_CONFLICT'].includes(error.code)) {
              return { ok:false, code:error.code, message:error.message };
            }
            report('sample_export', {code:'UNAVAILABLE'});
            return { ok:false, code:'EXPORT_UNAVAILABLE', message:'导出服务暂不可用，请重试' };
          }
        }
        const scopeMismatch = (expected) => (sameScope(expected, scope) ? null : SCOPE_ERROR);
        if (stagingPhoto) {
          if (!directPhotoUpload || initial) return { ok: false, code: 'SETUP', message: '演示仓库直传尚未启用' };
          const [requestId, sampleId, expected, stagedId] = args;
          if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) ||
              typeof sampleId !== 'string' || (sampleId && !SAMPLE_ID.test(sampleId))) {
            return { ok: false, code: 'ACTION', message: '缺少有效的图片提交编号' };
          }
          const mismatch = scopeMismatch(readScope(expected));
          if (mismatch) return mismatch;
          if (sampleId) {
            const api = createWarehouseApi(() => data.state, () => {});
            const sample = await api.getSample(sampleId);
            if (!sample?.sample.canEdit) return { ok: false, code: 'REJECTED', message: '当前样品不可编辑' };
          } else {
            if (createPaused(env)) return { ok: false, code: 'PAUSE', message: '建档已暂停，请联系管理员' };
            const previous = createRequestState(data, userId, requestId);
            if (previous.status !== 'pending' || previous.reason === 'unverifiable') {
              return { ok: false, code: 'CONFLICT', message: '请先核对原提交编号' };
            }
          }
          if (action === PHOTO_RESERVE) return { ok: true, data: photoUpload.reserve(scope, sampleId, requestId) };
          const fileId = await photoUpload.finalize(scope, sampleId, requestId, stagedId);
          return fileId ? { ok: true, data: { fileId } }
            : { ok: false, code: 'IMAGE', message: '图片归档未完成，请重新提交 JPG 或 PNG 照片' };
        }
        const requestIdAt = () => (action === CREATE_REVIEW ? args[1] : args[0]);
        if ((action === CREATE_READ || action === CREATE_SEAL || action === CREATE_REVIEW) &&
          (typeof requestIdAt() !== 'string' || !REQUEST_ID.test(requestIdAt()))) {
          return { ok: false, code: 'ACTION', message: '缺少建档请求编号' };
        }
        // 只读核实：只查本人原号，不初始化仓库、不建档、不写 payload 或 revision
        if (action === CREATE_READ) {
          const mismatch = scopeMismatch(readScope(args[1]));
          if (mismatch) return mismatch;
          const terminal = createRequestState(data, userId, args[0]);
          return { ok: true, data: { ...boundCreateResult(data, terminal, terminal.canOpen), scope, createProtocol: CREATE_PROTOCOL } };
        }
        if (action === CREATE_SEAL) {
          const mismatch = scopeMismatch(readScope(args[1]));
          if (mismatch) return mismatch;
          const terminal = createRequestState(data, userId, args[0]);
          if (terminal.status !== 'pending' || terminal.reason === 'unverifiable') {
            return { ok: true, data: { ...boundCreateResult(data, terminal, terminal.canOpen), scope, createProtocol: CREATE_PROTOCOL } };
          }
          const sealedKey = `${userId}:${args[0]}`;
          const limit = sealQuota(data, userId, sealedKey);
          if (limit) {
            report('seal_quota', { code: `CAPACITY_${limit.toUpperCase()}` });
            return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY', scope, createProtocol: CREATE_PROTOCOL } };
          }
          data.createRequests = data.createRequests || {};
          data.createRequests[sealedKey] = { status: 'rejectedFinal', reason: SEAL_REASON };
          const sealedPayload = JSON.stringify(data);
          if (Buffer.byteLength(sealedPayload, 'utf8') > SEAL_LIMITS.payloadBytes) {
            return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY', scope, createProtocol: CREATE_PROTOCOL } };
          }
          if (!await commit(doc.revision, sealedPayload)) { sealConflict = true; continue; }
          const sealedKeys = Object.keys(data.createRequests)
            .filter((entryKey) => createEntryShape(data.createRequests[entryKey]) === 'sealed');
          if (sealedKeys.length >= SEAL_LIMITS.workspaceEntries * 0.75 ||
            sealedKeys.filter((entryKey) => entryKey.startsWith(`${userId}:`)).length >= SEAL_LIMITS.memberEntries * 0.75) {
            report('seal_quota', { code: 'SEAL_QUOTA_75' });
          }
          // 整文档额度也要到人预警：只按封存条数预警会漏掉「条数未满但字节已近上限」
          if (Buffer.byteLength(sealedPayload, 'utf8') >= SEAL_LIMITS.payloadBytes * 0.75) {
            report('seal_quota', { code: 'PAYLOAD_QUOTA_75' });
          }
          return { ok: true, data: { ...SEALED_STATE, scope, createProtocol: CREATE_PROTOCOL } };
        }
        if (action === SAMPLE_QR) {
          const sampleId = flatText(args[0]);
          if (!isSampleId(sampleId)) return { ok: false, code: 'ACTION', message: '样品编号无效' };
          // 与 getSample 同一可见规则；不存在与无权同一文案，不借错误区别暴露他人档案
          const sample = sampleOpen(data, sampleId, member);
          if (!sample) return { ok: false, code: 'REJECTED', message: '样品已归档或不存在' };
          const existing = readSampleQr(data, sampleId);
          // 有码直接返回：不写库、不涨 revision，历史样品因此只会补一次
          if (existing) return { ok: true, data: { payload: sampleQrPayload(existing), created: false } };
          const token = mintSampleQr(data, sampleId);
          const minted = JSON.stringify(data);
          if (Buffer.byteLength(minted, 'utf8') > SEAL_LIMITS.payloadBytes) {
            report('sample_qr_quota', { code: 'CAPACITY' });
            return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
          }
          // 并发首开只有一个提交能赢，输的一方重读后走「有码直接返回」分支
          if (!await commit(doc.revision, minted)) continue;
          return { ok: true, data: { payload: sampleQrPayload(token), created: true } };
        }
        // 物流查询：权限、可见范围、额度与同票租约都在占额度之前判定，拿到租约才出站。
        // 被拒绝的分支一律零写入、零出站，不消耗供应商调用；额度写在自己的额度文档里。
        if (action === TRACKING_QUERY) {
          const sampleId = flatText(args[0]);
          if (!isSampleId(sampleId)) return { ok: false, code: 'ACTION', message: '样品编号无效' };
          const resolved = trackingTarget(data, identity, sampleId);
          if (resolved.error) return resolved.error;
          const { carrier, trackingNo, ticket } = resolved;
          const config = trackingConfig();
          if (!tracking || !http || !config) {
            return { ok: false, code: 'PROVIDER_NOT_CONFIGURED', message: tracking ? tracking.MESSAGES.PROVIDER_NOT_CONFIGURED : '物流服务尚未开通' };
          }
          // 承运商与核验字段也必须在占额度之前判定：适配层同样会拒，但那已经消耗一次租约，
          // 用户补齐信息后会被自己的租约挡半小时。映射复用适配层的表，不另立一张。
          const match = tracking.resolveCarrier(config.provider, carrier);
          if (!match) return { ok: false, code: 'UNSUPPORTED_CARRIER', message: tracking.MESSAGES.UNSUPPORTED_CARRIER };
          // 页面还没有采集面单核验字段的授权与入口，先明确拒绝，不出站也不白花一次计费调用
          if (match.verification) {
            return { ok: false, code: 'VERIFICATION_REQUIRED', message: tracking.MESSAGES.VERIFICATION_REQUIRED };
          }
          // 额度落在独立的额度文档里，用该文档自己的 revision CAS 提交：一次放行只写这一份小文档，
          // 不与仓库写入抢 CAS，也不占仓库文档 384 KiB 的容量。没有注入额度存储即按「未开通」处理。
          if (!quotaStore) {
            return { ok: false, code: 'PROVIDER_NOT_CONFIGURED', message: tracking.MESSAGES.PROVIDER_NOT_CONFIGURED };
          }
          const reservation = await tracking.reserveQuota({
            store: quotaStore, ticket, member: resolved.userId, now: Date.now(), limits: tracking.readLimits(env),
          });
          if (!reservation.admitted) {
            trackingReport('tracking_query', tracking.sanitizeDiagnostics({ outcome: reservation.reason, carrier, trackingNo }));
            if (reservation.reason === 'RATE_LIMITED') {
              return {
                ok: false, code: 'RATE_LIMITED', message: tracking.MESSAGES.RATE_LIMITED,
                retryAfterSeconds: reservation.retryAfterSeconds,
              };
            }
            if (reservation.reason === 'PROVIDER_QUOTA') {
              return { ok: false, code: 'PROVIDER_QUOTA', message: tracking.MESSAGES.PROVIDER_QUOTA };
            }
            if (reservation.reason === 'CAPACITY') {
              return { ok: false, code: 'CAPACITY', message: '物流查询额度已达容量上限，请联系管理员' };
            }
            return { ok: false, code: 'LIMITER_UNAVAILABLE', message: tracking.MESSAGES.LIMITER_UNAVAILABLE };
          }
          const reply = await runTrackingQuery(config, carrier, trackingNo);
          // 出站期间成员可能被停用、包裹被交接或换票：回包前按最新文档复核，失效结果一律丢弃。
          // 额度已经在放行时用掉（可能已计费），不因丢弃结果而归还，否则重试即可免费打供应商。
          let fresh;
          try { fresh = await read(); }
          catch { return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' }; }
          if (!fresh || !fresh.payload) {
            return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库或已停用，请联系管理员' };
          }
          let rechecked;
          try { rechecked = trackingTarget(JSON.parse(fresh.payload), identity, sampleId); }
          catch { return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' }; }
          const changed = !rechecked.error &&
            (rechecked.carrier !== carrier || rechecked.trackingNo !== trackingNo || rechecked.ticket !== ticket);
          if (rechecked.error || changed) {
            trackingReport('tracking_query', tracking.sanitizeDiagnostics({ outcome: 'STALE', carrier, trackingNo }));
            return rechecked.error || { ok: false, code: 'REJECTED', message: '运单或权限已变更，请重新查询' };
          }
          return reply;
        }
        if (action === 'uploadSampleSheet') {
          if (initial || !validStorage || !filePrefix || !sheetKey || !upload) return { ok: false, code: 'SETUP', message: '商品信息表存储尚未配置' };
          const [name, encoded, requestId, sampleId, expected] = args;
          const mismatch = scopeMismatch(expected); if (mismatch) return mismatch;
          if (!sheetName(name) || !REQUEST_ID.test(requestId || '') || (sampleId && !isSampleId(sampleId))) {
            return { ok: false, code: 'REJECTED', message: '商品信息表文件或提交编号无效' };
          }
          if (sampleId && !data.state.samples.some((v) => v.id === sampleId && !v.deleted &&
            (member.role === 'admin' || (v.ownerId === userId && !v.handoverPending)))) {
            return { ok: false, code: 'REJECTED', message: '不能为此样品上传信息表' };
          }
          if (typeof encoded !== 'string' || encoded.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
            return { ok: false, code: 'REJECTED', message: '信息表须在 512 KiB 以内' };
          }
          const bytes = Buffer.from(encoded, 'base64');
          const ext = name.split('.').pop().toLowerCase();
          const signature = { pdf: '255044462d', xls: 'd0cf11e0a1b11ae1', xlsx: '504b0304' }[ext];
          if (bytes.length > 524288 || !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
            return { ok: false, code: 'REJECTED', message: '信息表格式与文件内容不符或文件过大' };
          }
          const ownerScope = sampleId || requestId;
          const digest = createHash('sha256').update(bytes).digest('hex');
          const path = imageDirectory + 'sheets/' + identity + '/' + ownerScope + '/' + digest + '.' + ext;
          const fileId = await upload(path, bytes);
          if (fileId !== filePrefix + path) return { ok: false, code: 'SETUP', message: '信息表存储目标不匹配' };
          return { ok: true, data: { name, fileId, ticket: sheetTicket(identity, ownerScope, fileId, name) } };
        }
        if (action === 'uploadImage') {
          if (directPhotoUpload) return { ok: false, code: 'IMAGE', message: '请重新进入页面后使用图片直传' };
          const [encoded] = args;
          if (initial || !filePrefix) return { ok: false, code: 'SETUP', message: '云图片存储尚未配置，请联系管理员' };
          if (typeof encoded !== 'string' || encoded.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
            return { ok: false, code: 'IMAGE', message: '图片大小须在 512 KiB 以内' };
          }
          const buffer = Buffer.from(encoded, 'base64');
          const jpg = buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
          const png = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
          if ((!jpg && !png) || buffer.length > 524288) return { ok: false, code: 'IMAGE', message: '仅支持 512 KiB 以内的 JPG 或 PNG' };
          const path = imagePath(OPENID, imageDirectory) + randomUUID() + (jpg ? '.jpg' : '.png');
          const fileId = await upload(path, buffer);
          if (demoRelease && fileId !== filePrefix + path) {
            return { ok: false, code: 'IMAGE', message: '图片存储目标未通过校验，请联系管理员' };
          }
          return { ok: true, data: { fileId } };
        }

        // 样品新码：只按新码的专用前缀和完整格式处理，坏码与不支持的版本一律查无可见记录，
        // 不落回旧编号、单件、类型或货架流程，也不进人员邀请；解析只读，不写库、不涨 revision
        if (action === 'resolveCode') {
          const scanned = flatText(args[0]);
          if (SAMPLE_QR_NAMESPACE.test(scanned)) {
            if (!SAMPLE_QR_PAYLOAD.test(scanned)) return { ok: true, data: null };
            const sample = sampleOpen(data, sampleQrSampleId(data, scanned), member);
            return { ok: true, data: sample ? { kind: 'sample', sampleId: sample.id } : null };
          }
        }
        const creating = action === 'saveSample' && !args[1];
        const reviewing = action === CREATE_REVIEW;
        const requestId = reviewing ? args[1] : args[2];
        const sampleId = reviewing ? '' : (args[1] || '');
        const checkSheetUpload = () => {
          const change = args[0]?.sheetChange;
          if (change?.op !== 'replace') return;
          if (!sheetKey || !sheetName(change.name) || typeof change.fileId !== 'string' ||
            change.ticket !== sheetTicket(identity, sampleId || requestId, change.fileId, change.name)) {
            throw new Error('信息表未通过本次样品上传核对，请重新选择');
          }
        };
        const legacyRoot = filePrefix + imageDirectory + identity + '/';
        const acceptsNewImage = (file) =>
          (typeof requestId === 'string' && REQUEST_ID.test(requestId) && photoUpload &&
            photoUpload.accepts(file, scope, sampleId, requestId)) ||
          (!directPhotoUpload && filePrefix && file.startsWith(legacyRoot) &&
            /^[a-f0-9-]{36}\.(jpg|png)$/.test(file.slice(legacyRoot.length)));
        // 新协议把意图放在 args[0] 之外：旧摘要只对 args[0] 取摘要，旧成功记录仍可按原字段回放
        const intent = (creating || reviewing) ? readCreateIntent(reviewing ? args[2] : args[3]) : null;
        let digest = '';
        if (creating || reviewing) {
          // 意图形状在终态之后判定；范围只对合法意图校验，坏形状不会把已有终态变成 ACTION
          if (intent && intent !== false) {
            const mismatch = scopeMismatch(intent.scope);
            if (mismatch) return mismatch;
          }
          if (reviewing && !intent) return { ok: false, code: 'ACTION', message: '建档意图无效' };
          // 顺序固定：先按原号定终态 → 再识别合法成功记录 → 最后才是新提交的意图、授权、字段与候选校验
          const pre = preflightCreate({ data, userId, fields: args[0] || {}, intent, requestId, env: createEnv, envId: context.ENV });
          if (pre.error) return { ok: false, ...pre.error };
          if (pre.sealed) {
            // 旧在途函数和旧客户端只认 CONFLICT；新协议才拿结构化终态
            if (!intent && creating) return { ok: false, code: 'CONFLICT', message: '这次建档请求已用于其他内容' };
            return { ok: true, data: { ...SEALED_STATE, scope, createProtocol: CREATE_PROTOCOL } };
          }
          if (pre.terminal) return { ok: true, data: { ...boundCreateResult(data, pre.terminal,
            sampleOpenable(data, userId, pre.terminal.id)), scope, createProtocol: CREATE_PROTOCOL } };
          // 停写闸门只挡写入与预核：回滚窗口内旧客户端与已打开的新页面都不得再建档，终态与查询照常
          if (createPaused(env)) return { ok: false, code: 'PAUSE', message: '建档已暂停，请联系管理员后再提交' };
          try { checkSheetUpload(); } catch (error) { return errorResult(error); }
          if (demoRelease) {
            try { checkImages(args[0], '', data.state, inImageScope, acceptsNewImage); }
            catch (error) { return errorResult(error); }
          }
          if (reviewing) {
            // 预核用真实保存逻辑在克隆状态上校验字段与档案资格：坏字段在写槽与正式提交之前就挡住
            const invalid = await dryRunCreate(data, args[0]);
            if (invalid) return invalid;
            if (pre.review) return { ok: true, data: { ...pre.review, scope, createProtocol: CREATE_PROTOCOL } };
            return { ok: true, data: { status: 'pending', candidates: [], reviewToken: '', scope, createProtocol: CREATE_PROTOCOL } };
          }
          if (pre.review) return { ok: true, data: { ...pre.review, scope, createProtocol: CREATE_PROTOCOL } };
          digest = pre.digest;
        }
        const arity = DETAIL_WRITE_ARITY.get(action);
        const detailOperationId = arity === undefined ? undefined : args[arity];
        if (action === 'addSampleNote' && (detailOperationId === undefined || args[arity + 1] !== writeScope())) {
          return { ok: false, code: 'SCOPE', message: '请重新打开样品后提交跟进' };
        }
        let detailReceiptKey;
        let detailDigest;
        if (detailOperationId !== undefined) {
          if (typeof detailOperationId !== 'string' || !/^[A-Za-z0-9-]{16,96}$/.test(detailOperationId)) {
            return { ok: false, code: 'ACTION', message: '操作编号无效' };
          }
          if (args[arity + 1] !== undefined && args[arity + 1] !== writeScope()) {
            return { ok: false, code: 'SCOPE', message: '当前成员身份或仓库已变化' };
          }
          detailReceiptKey = identity + ':' + detailOperationId;
          detailDigest = memberKey(JSON.stringify([action, ...args.slice(0, arity)]));
          const receipt = data.detailReceipts?.[detailReceiptKey];
          if (receipt) {
            if (receipt !== detailDigest) return { ok: false, code: 'CONFLICT', message: '操作编号已用于其他内容' };
            return { ok: true, data: { operationId: detailOperationId } };
          }
        }
        let result;
        try {
          const api = createWarehouseApi(() => data.state, (next) => { data.state = next; });
          if (readActions.has(action) || writeActions.has(action)) {
            result = membershipAction(data, action, args, identity, member);
            if (action === 'getMembershipAdmin' && webEnabled && !web) {
              result.webAdminUrl = ADMIN_URL;
              result.webPhoneRequired = Boolean(phoneDenied);
            }
            validateState(data.state);
          } else if (action === 'getSampleSheet') {
            const { name, fileId } = await api.getSampleSheet(args[0]);
            if (!filePrefix || !fileId.startsWith(filePrefix + imageDirectory + 'sheets/')) throw new Error('信息表存储目标无效');
            const [url] = await temporaryUrls([fileId], 60);
            if (!url) throw new Error('信息表暂时无法预览，请重试');
            result = { name, url };
          } else if (action === 'getTarget') {
            const user = data.state.users.find((entry) => entry.id === userId && entry.active);
            if (user.role !== 'admin') throw new Error('仅管理员可操作');
            result = target(context);
          } else if (action === 'addUser') {
            const fields = args[0];
            if (!fields || !validOpenId(fields.openId) || data.members[memberKey(fields.openId)]) {
              throw new Error('请填写尚未登记的微信 OpenID');
            }
            if (data.people?.applications?.some((item) => item.identity === memberKey(fields.openId) && item.status === 'pending')) {
              throw new Error('该微信已提交加入申请，请在待审批列表办理');
            }
            if (typeof fields.name !== 'string' || fields.name.trim().length > 32) throw new Error('请输入 1–32 字姓名');
            result = await api.addUser(fields);
            data.members[memberKey(fields.openId)] = result.id;
          } else {
            if (action === 'saveSample' && !creating) checkSheetUpload();
            if (action === 'saveSample' && !(creating && demoRelease)) {
              checkImages(args[0], args[1], data.state, inImageScope, acceptsNewImage);
            }
            result = await api[action](...args);
          }
        } catch (error) {
          return errorResult(error);
        }
        if (detailReceiptKey) {
          data.detailReceipts ||= {};
          data.detailReceipts[detailReceiptKey] = detailDigest;
          result = { operationId: detailOperationId };
        }
        if (creating) {
          if (data.onsiteRelease?.releaseId && result.deliveryMode === 'onsite') {
            if (!onsite) return { ok: false, code: 'ONSITE_SETUP', message: '现场流程版本暂不可用。' };
            try {
              const release = await onsite.loadRelease(workspaceId, data.onsiteRelease.releaseId);
              bindOnsite(data.state.samples.find(sample => sample.id === result.id), release);
              validateState(data.state);
              result = boundCreateResult(data, result, true);
            } catch {
              return { ok: false, code: 'ONSITE_SETUP', message: '现场流程版本暂不可用，请保留草稿后重试。' };
            }
          }
          data.createRequests = data.createRequests || {};
          data.createRequests[`${userId}:${requestId}`] = intent
            ? { status: 'committed', digestVersion: 2, digest, id: result.id }
            : { digest, id: result.id };
          // 与建档记录同一次提交发码：码和登记记录同生，重放已在终态返回，不会重复发码
          mintSampleQr(data, result.id);
        }
        if ((initial && action !== 'getTarget' && !readActions.has(action)) || WRITES.has(action) || writeActions.has(action)) {
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload, 'utf8') > 384 * 1024) {
            return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
          }
          if (!await commit(doc.revision, payload)) continue;
        }
        if (web && result && ['getSample', 'getSnapshot'].includes(action)) result.revision = doc.revision;
        if (action === 'getSample' && result) result.detailScope = writeScope();
        // 建档动作的成功回包也带本轮范围：客户端先核对范围再落地、清槽或换号
        if ((creating || reviewing) && result && typeof result === 'object') {
          result.scope = scope;
          result.createProtocol = CREATE_PROTOCOL;
        }
        if (action === 'getSnapshot' && result && typeof result === 'object') {
          // 稳定工作区与成员标识：客户端据此按 AppID／环境／工作区／已验证账号保存未决槽
          result.workspace = scope;
          if (args[0]?.exportOptions === true && member.role === 'admin' &&
              member.sampleExport === true && exportService?.filterOptions) {
            result.exportFilterOptions = exportService.filterOptions(result);
          }
          // 服务端能力标识：旧版云函数没有 workspace／createProtocol，新版客户端据此暂停建档而不是退回隐式新建
          result.createProtocol = CREATE_PROTOCOL;
          // 停写闸门也随快照下发：已打开的页面在每次动作前重取快照即可发现
          result.createPaused = createPaused(env);
          if (args[0]?.thumbnails === true) await addThumbnails(result, context.ENV);
        }
        if (demo && action === 'getSnapshot') {
          const { user, workspace, revision, samples, categoryNodes, types } = result;
          result = { user: { id: user.id, name: user.name, role: user.role, active: true }, workspace, revision, categoryNodes, types,
            samples: samples.map(({ id, name, code, category, categoryId, supplier, quantity, statusLabel, ownerName, canEdit }) =>
              ({ id, name, code, category, categoryId, supplier, quantity, statusLabel, ownerName, canEdit })) };
          if (args[0]?.memberDirectory === true) {
            const wechatMembers = new Set(Object.values(data.members));
            result.memberDirectory = data.state.users.filter(user => wechatMembers.has(user.id))
              .map(({ name, role, active }) => ({ name, role, active }));
          }
        }
        if (demo && action === 'getSample' && !result?.sample?.canEdit) return { ok: false, code: 'WEB_ROLE', message: '仅可编辑网页演示登记的样品' };
        if (action === 'getSample' && result && result.sample.images.length) {
          try {
            const allowed = result.sample.images.filter(inImageScope);
            const urls = allowed.length ? await temporaryUrls(allowed) : [];
            const byFile = new Map(allowed.map((id, index) => [id, urls[index]]));
            result.sample.imageUrls = result.sample.images.map((id) => byFile.get(id) || '');
          } catch (error) {
            report('image_urls', error);
            result.sample.imageUrls = result.sample.images.map(() => '');
          }
        }
        return { ok: true, data: mayViewSensitive(data.state, member) ? result : stripSensitiveResult(result) };
      }
      if (sealConflict) return { ok: true, data: { status: 'pending', reason: 'conflict', code: 'CONFLICT' } };
      return { ok: false, code: 'CONFLICT', message: '仓库数据正在更新，请重试' };
    } catch (error) {
      report('warehouse', error);
      return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' };
    }
  };
}

module.exports = { createHandler, configuredTarget, emptyWarehouse, errorResult, APP_ID, COLLECTION, DOCUMENT, WORKSPACE_ID, CREATE_PROTOCOL };
