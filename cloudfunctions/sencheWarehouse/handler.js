const { createHash, createHmac, randomUUID } = require('node:crypto');
const { createWarehouseApi, validateState, typeVisible, typeSelectable, typeCategory } = require('./warehouse');

const APP_ID = 'wxdbd4937796c689f8';
const DEFAULT_FUNCTION_NAME = 'sencheWarehouse';
const DEFAULT_COLLECTION = 'senche_warehouse';
const DEFAULT_DOCUMENT = 'main';
function configuredTarget(env = process.env) {
  return {
    functionName: env.SENCHE_WAREHOUSE_FUNCTION || DEFAULT_FUNCTION_NAME,
    collection: env.SENCHE_WAREHOUSE_COLLECTION || DEFAULT_COLLECTION,
    document: env.SENCHE_WAREHOUSE_DOCUMENT || DEFAULT_DOCUMENT,
  };
}
const { functionName: FUNCTION_NAME, collection: COLLECTION, document: DOCUMENT } = configuredTarget();
const CREATE_READ = 'getCreateRequestResult';
const CREATE_SEAL = 'sealCreateRequest';
const READS = new Set(['getSnapshot', 'getSample', 'resolveCode', 'getTarget', 'receiptResult', CREATE_READ]);
// 封存列在 WRITES 只为通过动作白名单：它自带 CAS 分支，不进入通用提交块
const WRITES = new Set([
  'saveSample', 'deleteSample', 'shipSample', 'receiveSamples', 'disposeUnits',
  'openException', 'addExceptionNote', 'resolveException', 'openUnclaimedParcel',
  'linkParcelException', 'addUser', 'handoverUser', 'logScan', 'updateType', CREATE_SEAL,
]);
const memberKey = (openId) => createHash('sha256').update(openId).digest('hex');
const WORKSPACE_ID = createHash('sha256').update([FUNCTION_NAME, COLLECTION, DOCUMENT].join('/')).digest('hex').slice(0, 16);
const CREATE_PROTOCOL = 2;
// 候选核对令牌的签名密钥：生产环境必须配置，缺省值只保证本机与隔离环境可验签
const SIGNING_KEY = process.env.SENCHE_WAREHOUSE_SIGNING_KEY ||
  createHash('sha256').update(['senche-create-review', APP_ID, FUNCTION_NAME, COLLECTION, DOCUMENT].join('/')).digest('hex');
// 兼容期旧入口开关：灰度结束后置 block 即可停写旧客户端建档，不用改代码重发
const LEGACY_CREATE = (process.env.SENCHE_LEGACY_CREATE || 'allow') !== 'block';
const REQUEST_ID = /^[A-Za-z0-9-]{16,96}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const SAMPLE_ID = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const SEAL_REASON = 'closedBeforeCommit';
const COMMITTED_KEYS = new Set(['status', 'digestVersion', 'digest', 'id']);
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

// 建档请求记录只有三种合法形状：新版成功、旧版成功、封存；缺键与坏值必须区分，其余一律视为无法核实
function createEntryShape(entry) {
  if (entry === undefined) return 'absent';
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return 'corrupt';
  const keys = Object.keys(entry);
  if (entry.status === 'rejectedFinal') {
    return keys.sort().join(',') === 'reason,status' && entry.reason === SEAL_REASON ? 'sealed' : 'corrupt';
  }
  if (entry.status === 'committed') {
    // 只认当前支持的指纹版本：未知版本既不能回放，也不能当空值覆盖
    return entry.digestVersion === CREATE_PROTOCOL && DIGEST.test(String(entry.digest || '')) &&
      SAMPLE_ID.test(String(entry.id || '')) && keys.every((key) => COMMITTED_KEYS.has(key)) ? 'committed' : 'corrupt';
  }
  if ('status' in entry) return 'corrupt';
  return keys.sort().join(',') === 'digest,id' && DIGEST.test(String(entry.digest || '')) && SAMPLE_ID.test(String(entry.id || '')) ? 'legacy' : 'corrupt';
}

// 缺键才是「没有记录」；已存在但取值为 null 的坏条目必须报无法核实，不得被当成空位覆盖
function storedEntry(store, key) {
  return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : undefined;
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
  return { v: 2, intent: intent.intent, review: intent.review || '', fields: normalized };
}

// 意图必须放在 args[0] 之外：旧摘要只对 args[0] 取摘要，旧成功记录才可按原字段回放
function readCreateIntent(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.intent !== 'useExisting' && value.intent !== 'createNew') return false;
  const review = value.review === undefined || value.review === null ? '' : value.review;
  if (typeof review !== 'string' || (review && !DIGEST.test(review))) return false;
  return { intent: value.intent, review };
}

// 候选与选用资格在同一份 state、同一 revision 内按共享权限判定；可用件只计已上架且可交付的单件
function createCandidates(state, fields, viewer) {
  const name = flatName(fields.name);
  if (!name) return [];
  const category = Array.isArray(fields.category) ? fields.category.join(' / ') : '';
  return state.types
    .filter((type) => typeVisible(state, type, viewer) && flatName(type.name) === name)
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
function reviewToken(createKey, fields, candidates) {
  return createHmac('sha256', SIGNING_KEY)
    .update(JSON.stringify({ v: CREATE_PROTOCOL, key: createKey, profile: profileDigest(fields), rows: reviewDigest(candidates) }))
    .digest('hex');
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

function imagePath(openId) {
  return `senche-warehouse/${memberKey(openId)}/`;
}

function checkImages(fields, id, state, openId, prefix) {
  if (!fields || fields.images === undefined) return;
  const previous = state.samples.find((sample) => sample.id === id);
  const existing = (previous && previous.images) || [];
  if (!Array.isArray(fields.images) || fields.images.length > 9 || fields.images.some((file) =>
    typeof file !== 'string' || (!existing.includes(file) &&
      (!prefix || !file.startsWith(prefix + imagePath(openId)) ||
        !/^[a-f0-9-]{36}\.(jpg|png)$/.test(file.split('/').pop()))))) {
    throw new Error('请重新上传有效的样品图片');
  }
}

function actualTarget(context) {
  return { functionName: FUNCTION_NAME, envId: context.ENV || '', collection: COLLECTION, document: DOCUMENT };
}

function createHandler({ read, commit, upload, temporaryUrls, filePrefix, report = () => {}, target = actualTarget }) {
  return async function handle(event, context) {
    const { OPENID, APPID } = context;
    if (APPID !== APP_ID || !validOpenId(OPENID)) {
      return { ok: false, code: 'IDENTITY', message: '微信身份校验失败' };
    }
    const { action, args = [] } = event || {};
    if (action === 'identity') return { ok: true, data: OPENID };
    if ((!READS.has(action) && !WRITES.has(action) && action !== 'uploadImage') || !Array.isArray(args)) {
      return { ok: false, code: 'ACTION', message: '不支持此操作' };
    }
    // 封存的 CAS 重试耗尽必须回结构化待核实，不能落成通用错误通道
    let sealConflict = false;
    try {
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const doc = await read();
        if (!doc || !Number.isSafeInteger(doc.revision) || doc.revision < 0) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const initial = !doc.payload;
        if (initial && (doc.revision !== 0 || doc.bootstrapOpenId !== OPENID)) {
          return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库，请联系管理员' };
        }
        // 引导账号也不能借新 action 隐式初始化：未配置就是 SETUP，不建 payload、不推 revision
        if (initial && (action === CREATE_READ || action === CREATE_SEAL)) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const data = initial ? emptyWarehouse(OPENID, doc.bootstrapName || '仓库管理员') : JSON.parse(doc.payload);
        const userId = data.members[memberKey(OPENID)];
        if (!data.state.users.some((user) => user.id === userId && user.active)) {
          return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库或已停用，请联系管理员' };
        }
        data.state.userId = userId;
        validateState(data.state);
        if ((action === CREATE_READ || action === CREATE_SEAL) &&
          (typeof args[0] !== 'string' || !REQUEST_ID.test(args[0]))) {
          return { ok: false, code: 'ACTION', message: '缺少建档请求编号' };
        }
        // 只读核实：只查本人原号，不初始化仓库、不建档、不写 payload 或 revision
        if (action === CREATE_READ) return { ok: true, data: createRequestState(data, userId, args[0]) };
        if (action === CREATE_SEAL) {
          const terminal = createRequestState(data, userId, args[0]);
          if (terminal.status !== 'pending' || terminal.reason === 'unverifiable') return { ok: true, data: terminal };
          const sealedKey = `${userId}:${args[0]}`;
          const limit = sealQuota(data, userId, sealedKey);
          if (limit) {
            report('seal_quota', { code: `CAPACITY_${limit.toUpperCase()}` });
            return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY' } };
          }
          data.createRequests = data.createRequests || {};
          data.createRequests[sealedKey] = { status: 'rejectedFinal', reason: SEAL_REASON };
          const sealedPayload = JSON.stringify(data);
          if (Buffer.byteLength(sealedPayload, 'utf8') > SEAL_LIMITS.payloadBytes) {
            return { ok: true, data: { status: 'pending', reason: 'capacity', code: 'CAPACITY' } };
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
          return { ok: true, data: { status: 'rejectedFinal', reason: SEAL_REASON } };
        }
        if (action === 'uploadImage') {
          const [encoded] = args;
          if (initial || !filePrefix) return { ok: false, code: 'SETUP', message: '云图片存储尚未配置，请联系管理员' };
          if (typeof encoded !== 'string' || encoded.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
            return { ok: false, code: 'IMAGE', message: '图片大小须在 512 KiB 以内' };
          }
          const buffer = Buffer.from(encoded, 'base64');
          const jpg = buffer.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
          const png = buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
          if ((!jpg && !png) || buffer.length > 524288) return { ok: false, code: 'IMAGE', message: '仅支持 512 KiB 以内的 JPG 或 PNG' };
          const fileId = await upload(imagePath(OPENID) + randomUUID() + (jpg ? '.jpg' : '.png'), buffer);
          return { ok: true, data: { fileId } };
        }

        const creating = action === 'saveSample' && !args[1];
        const requestId = args[2];
        if (creating && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) {
          return { ok: false, code: 'ACTION', message: '缺少建档请求编号' };
        }
        // 新协议把意图放在 args[0] 之外：旧摘要只对 args[0] 取摘要，旧成功记录仍可按原字段回放
        const intent = creating ? readCreateIntent(args[3]) : null;
        const createKey = creating ? `${userId}:${requestId}` : '';
        const legacyDigest = creating ? createHash('sha256').update(JSON.stringify(args[0] || {})).digest('hex') : '';
        const creator = creating ? data.state.users.find((entry) => entry.id === userId) : null;
        const digest = creating && intent
          ? createHash('sha256').update(JSON.stringify(canonicalCreate(args[0], intent, creator.role === 'admin'))).digest('hex')
          : '';
        if (creating) {
          // 顺序固定：先按原号定终态 → 再识别合法成功记录 → 最后才是新提交的意图、授权、字段与候选校验
          const previous = storedEntry(data.createRequests || {}, createKey);
          const shape = createEntryShape(previous);
          if (shape === 'sealed') {
            // 旧在途函数和旧客户端只认 CONFLICT；新协议才拿结构化终态
            if (!intent) return { ok: false, code: 'CONFLICT', message: '这次建档请求已用于其他内容' };
            return { ok: true, data: { status: 'rejectedFinal', reason: SEAL_REASON } };
          }
          if (shape === 'corrupt') return { ok: false, code: 'CONFLICT', message: '该建档请求的原记录无法核实，请联系管理员' };
          if (shape === 'committed' || shape === 'legacy') {
            // 意图形状不影响已成功的原号：先报告终态，无法比对内容时才拒绝并引导按原号查询
            const expected = shape === 'legacy' ? legacyDigest : (intent ? digest : '');
            if (!expected || previous.digest !== expected) {
              return { ok: false, code: 'CONFLICT', message: '这次建档请求已用于其他内容，请按原编号查询结果' };
            }
            if (!intent) return { ok: true, data: { id: previous.id } };
            return { ok: true, data: { status: 'committed', id: previous.id, canOpen: sampleOpenable(data, userId, previous.id) } };
          }
          if (intent === false) return { ok: false, code: 'ACTION', message: '建档意图无效' };
          const fields = args[0] || {};
          if (!intent) {
            // 旧客户端仍可显式选用已有档案，但不再允许空 typeId 隐式新建；兼容期可用开关停写旧入口
            if (!LEGACY_CREATE || !flatText(fields.typeId)) {
              return { ok: false, code: 'REJECTED', message: '请升级小程序后再提交：新建规格档案前需核对同名候选' };
            }
          } else if (intent.intent === 'useExisting') {
            const typeId = flatText(fields.typeId);
            if (!typeId) return { ok: false, code: 'REJECTED', message: '请选择有效的规格档案' };
            const type = data.state.types.find((entry) => entry.id === typeId);
            // 无权档案与不存在的档案同一提示：不得借错误文案暴露他人私有档案
            if (!type || !typeVisible(data.state, type, creator)) {
              return { ok: false, code: 'REJECTED', message: '请选择有效的规格档案' };
            }
            if (!typeSelectable(data.state, type, creator)) {
              return { ok: false, code: 'REJECTED', message: '该规格档案已归档，不能用于新寄样' };
            }
          } else {
            if (flatText(fields.typeId)) return { ok: false, code: 'REJECTED', message: '新建规格档案不能同时选用已有档案' };
            if (!flatText(fields.spec)) return { ok: false, code: 'REJECTED', message: '请填写可辨认规格' };
            const candidates = createCandidates(data.state, fields, creator);
            const token = candidates.length ? reviewToken(createKey, fields, candidates) : '';
            // 令牌绑定了本次资料与当次候选：候选新增、消失、归档或资料变化（含清空）都必须重新核对
            if (intent.review !== token) {
              return {
                ok: true,
                data: {
                  status: 'needsReview',
                  reason: intent.review ? 'candidatesChanged' : 'candidatesFound',
                  candidates, reviewToken: token,
                },
              };
            }
          }
        }
        let result;
        try {
          const api = createWarehouseApi(() => data.state, (next) => { data.state = next; });
          if (action === 'getTarget') {
            const user = data.state.users.find((entry) => entry.id === userId && entry.active);
            if (user.role !== 'admin') throw new Error('仅管理员可操作');
            result = target(context);
          } else if (action === 'addUser') {
            const fields = args[0];
            if (!fields || !validOpenId(fields.openId) || data.members[memberKey(fields.openId)]) {
              throw new Error('请填写尚未登记的微信 OpenID');
            }
            result = await api.addUser(fields);
            data.members[memberKey(fields.openId)] = result.id;
          } else {
            if (action === 'saveSample') checkImages(args[0], args[1], data.state, OPENID, filePrefix);
            result = await api[action](...args);
          }
        } catch (error) {
          return errorResult(error);
        }
        if (creating) {
          data.createRequests = data.createRequests || {};
          data.createRequests[createKey] = intent
            ? { status: 'committed', digestVersion: 2, digest, id: result.id }
            : { digest: legacyDigest, id: result.id };
        }
        if ((initial && action !== 'getTarget') || WRITES.has(action)) {
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload, 'utf8') > 384 * 1024) {
            return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
          }
          if (!await commit(doc.revision, payload)) continue;
        }
        if (action === 'getSnapshot' && result && typeof result === 'object') {
          // 稳定工作区与成员标识：客户端据此按 AppID／环境／工作区／已验证账号保存未决槽
          result.workspace = { id: WORKSPACE_ID, memberId: userId, accountId: memberKey(OPENID) };
          // 服务端能力标识：旧版云函数没有 workspace／createProtocol，新版客户端据此暂停建档而不是退回隐式新建
          result.createProtocol = CREATE_PROTOCOL;
        }
        if (action === 'getSample' && result && result.sample.images.length) {
          try {
            result.sample.imageUrls = await temporaryUrls(result.sample.images);
          } catch (error) {
            report('image_urls', error);
            result.sample.imageUrls = result.sample.images.map(() => '');
          }
        }
        return { ok: true, data: result };
      }
      if (sealConflict) return { ok: true, data: { status: 'pending', reason: 'conflict', code: 'CONFLICT' } };
      return { ok: false, code: 'CONFLICT', message: '仓库数据正在更新，请重试' };
    } catch (error) {
      report('warehouse', error);
      return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' };
    }
  };
}

module.exports = { createHandler, configuredTarget, errorResult, APP_ID, COLLECTION, DOCUMENT };
