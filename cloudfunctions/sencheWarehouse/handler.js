const { createHash, randomUUID } = require('node:crypto');
const { createWarehouseApi, validateState, stripSensitiveResult } = require('./warehouse');
const { membershipAction, readActions, writeActions, publicActions, verifiedPhoneKey } = require('./membership');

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
const READS = new Set(['getSnapshot', 'getSample', 'resolveCode', 'getTarget', 'receiptResult']);
const WRITES = new Set([
  'saveSample', 'deleteSample', 'shipSample', 'receiveSamples', 'disposeUnits',
  'openException', 'addExceptionNote', 'resolveException', 'openUnclaimedParcel',
  'linkParcelException', 'receiveLateArrival', 'shelveLateUnit', 'correctLateUnit', 'addUser', 'handoverUser', 'logScan',
]);
const DETAIL_WRITE_ARITY = new Map([
  ['disposeUnits', 5], ['openException', 2], ['addExceptionNote', 2], ['resolveException', 2],
  ['receiveLateArrival', 2], ['shelveLateUnit', 3], ['correctLateUnit', 4],
]);
const memberKey = (openId) => createHash('sha256').update(openId).digest('hex');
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

function checkImages(fields, id, state, openId, prefix, directory, inImageScope) {
  if (!fields || fields.images === undefined) return;
  const previous = state.samples.find((sample) => sample.id === id);
  const existing = (previous && previous.images) || [];
  if (!Array.isArray(fields.images) || fields.images.length > 9 || fields.images.some((file) =>
    typeof file !== 'string' || !inImageScope(file) || (!existing.includes(file) &&
      (!prefix || !file.startsWith(prefix + imagePath(openId, directory)) ||
        !/^[a-f0-9-]{36}\.(jpg|png)$/.test(file.split('/').pop()))))) {
    throw new Error('请重新上传有效的样品图片');
  }
}

function actualTarget(context) {
  return { functionName: FUNCTION_NAME, envId: context.ENV || '', collection: COLLECTION, document: DOCUMENT };
}

function createHandler({ read, commit, upload, temporaryUrls, filePrefix, getPhoneNumber, phoneSecret,
  imageDirectory = DEFAULT_IMAGE_DIRECTORY, demoRelease, allowLegacyEnrollment = false,
  report = () => {}, target = actualTarget }) {
  if (!/^(?:[a-zA-Z0-9_-]+\/)+$/.test(imageDirectory)) throw new Error('Invalid warehouse image directory');
  const demoPrefix = demoRelease && `cloud://${demoRelease.envId}.`;
  const validStorage = !demoRelease || (
    typeof filePrefix === 'string' && filePrefix.startsWith(demoPrefix) &&
    /^[a-z0-9-]+\/$/.test(filePrefix.slice(demoPrefix.length))
  );
  const inImageScope = (file) => {
    if (!demoRelease) return true;
    const root = filePrefix + imageDirectory;
    return typeof file === 'string' && file.startsWith(root) &&
      /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-zA-Z0-9]+$/.test(file.slice(root.length));
  };
  return async function handle(event, context) {
    const { OPENID, APPID } = context;
    if (APPID !== APP_ID || !validOpenId(OPENID)) {
      return { ok: false, code: 'IDENTITY', message: '微信身份校验失败' };
    }
    const { action, args = [] } = event || {};
    if (demoRelease) {
      const actual = target(context);
      if (!validStorage || event?.sourceSha !== demoRelease.sourceSha ||
        ['appId', 'envId', 'functionName', 'collection', 'document', 'imageDirectory', 'sourceSha']
          .some((key) => actual[key] !== demoRelease[key])) {
        return { ok: false, code: 'TARGET', message: '演示仓库版本或云端目标不一致，请联系管理员' };
      }
      // Native identity is sufficient for a release check; no membership or warehouse data is returned.
      if (action === 'checkRelease') return { ok: true, data: actual };
    }
    if (action === 'identity' && allowLegacyEnrollment) return { ok: true, data: OPENID };
    if ((!READS.has(action) && !WRITES.has(action) && !readActions.has(action) && !writeActions.has(action)
      && action !== 'uploadImage') || !Array.isArray(args)) {
      return { ok: false, code: 'ACTION', message: '不支持此操作' };
    }
    if (['addUser', 'handoverUser'].includes(action) && !allowLegacyEnrollment) {
      return { ok: false, code: 'ACTION', message: '请通过人员管理办理' };
    }
    try {
      let phoneKey;
      const identity = memberKey(OPENID);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const doc = await read();
        if (!doc || !Number.isSafeInteger(doc.revision) || doc.revision < 0) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const initial = !doc.payload;
        if (initial && (doc.revision !== 0 || doc.bootstrapOpenId !== OPENID)) {
          return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库，请联系管理员' };
        }
        const data = initial ? emptyWarehouse(OPENID, doc.bootstrapName || '仓库管理员') : JSON.parse(doc.payload);
        const userId = data.members[identity];
        const member = data.state.users.find(user => user.id === userId);
        if (!member?.active && !publicActions.has(action)) {
          return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库或已停用，请联系管理员' };
        }
        if (member?.active) data.state.userId = userId;
        validateState(data.state);
        if (action === 'loginPhone' && !phoneKey) {
          try {
            phoneKey = await verifiedPhoneKey({ code: args[0], secret: phoneSecret, getPhoneNumber });
          } catch {
            return { ok: false, code: 'PHONE_AUTH', message: '手机号验证未完成，请重新授权或联系管理员' };
          }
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
          const path = imagePath(OPENID, imageDirectory) + randomUUID() + (jpg ? '.jpg' : '.png');
          const fileId = await upload(path, buffer);
          if (demoRelease && fileId !== filePrefix + path) {
            return { ok: false, code: 'IMAGE', message: '图片存储目标未通过校验，请联系管理员' };
          }
          return { ok: true, data: { fileId } };
        }

        const creating = action === 'saveSample' && !args[1];
        const requestId = args[2];
        if (creating && (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{16,96}$/.test(requestId))) {
          return { ok: false, code: 'ACTION', message: '缺少建档请求编号' };
        }
        const createKey = creating ? userId + ':' + requestId : '';
        const digest = creating ? createHash('sha256').update(JSON.stringify(args[0] || {})).digest('hex') : '';
        const previous = createKey && (data.createRequests || {})[createKey];
        if (previous) {
          if (previous.digest !== digest) return { ok: false, code: 'CONFLICT', message: '这次建档请求已用于其他内容' };
          return { ok: true, data: { id: previous.id } };
        }
        const writeScope = () => memberKey(JSON.stringify([target(context), APPID, identity, userId]));
        const arity = DETAIL_WRITE_ARITY.get(action);
        const detailOperationId = arity === undefined ? undefined : args[arity];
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
            result = membershipAction(data, action, args, identity, member, phoneKey);
            validateState(data.state);
          } else if (action === 'getTarget') {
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
            if (action === 'saveSample') checkImages(args[0], args[1], data.state, OPENID, filePrefix, imageDirectory, inImageScope);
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
          data.createRequests = data.createRequests || {};
          data.createRequests[createKey] = { digest, id: result.id };
        }
        if ((initial && action !== 'getTarget' && !readActions.has(action)) || WRITES.has(action) || writeActions.has(action)) {
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload, 'utf8') > 384 * 1024) {
            return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
          }
          if (!await commit(doc.revision, payload)) continue;
        }
        if (action === 'getSample' && result) result.detailScope = writeScope();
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
        return { ok: true, data: member?.sensitiveView === true ? result : stripSensitiveResult(result) };
      }
      return { ok: false, code: 'CONFLICT', message: '仓库数据正在更新，请重试' };
    } catch (error) {
      report('warehouse', error);
      return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' };
    }
  };
}

module.exports = { createHandler, configuredTarget, errorResult, APP_ID, COLLECTION, DOCUMENT };
