const { runtimeEnvironment } = require('./config/env.ts');
const {
  detailOperation, runWorkflow, sampleOpen, handleCreateReceipt, reviewCreateRequest, ADMIN_URL,
  PHONE_ADMIN_ACTIONS, WORKFLOW_ACTIONS, ONSITE_ACTIONS, ONSITE_MANAGEMENT, webDenied, CREATE_READ,
  CREATE_SEAL, CREATE_REVIEW, SAMPLE_QR, TRACKING_QUERY, EXPORT_READ, EXPORT_FILE, WRITES, validOpenId,
  routeRequest, configuredTarget, APP_ID, DEFAULT_IMAGE_DIRECTORY, memberKey, WORKSPACE_ID, createPaused,
  REQUEST_ID, SCOPE_ERROR, emptyWarehouse, actualTarget, COLLECTION, DOCUMENT, createRequestState,
  readCreateIntent, errorResult, createResultPresenter, createTrackingAction, flatText, CREATE_PROTOCOL,
  SEAL_LIMITS, sameScope, mintSampleQr, getOrCreateSampleQr, sampleQrSampleId, SAMPLE_QR_PAYLOAD,
  SAMPLE_QR_NAMESPACE, updateWebSession, updateAllowlist, runExport, checkImages, createUploadActions,
} = require('./actions/index.ts');
const { bindReadPrincipal, sheetName, createWarehouseApi, validateState, onsiteOperationId, onsitePhase } = require('@senche/database/warehouse');
const { membershipAction, readActions, writeActions, verifiedPhoneKey, phoneAdmission, admitPhone } = require('./membership');
const { handleOnsite, bindOnsite, boundCreateResult } = require('./onsite-runtime.ts');

function createHandler({ read: defaultRead, commit: defaultCommit, upload, download, temporaryUrls, filePrefix, getPhoneNumber, phoneSecret,
  imageDirectory = DEFAULT_IMAGE_DIRECTORY, demoRelease, allowLegacyEnrollment = false,
  tracking = null, http = null, quotaStore = null, exportService = null, exportJournal = null, workflow = null, onsite = null,
  publishOnsite = null, warehousePayloadLimit = SEAL_LIMITS.payloadBytes,
  report = () => {}, target = actualTarget, env = runtimeEnvironment() }) {
  const { workspaceId, createEnv, validStorage, sheetKey, sheetTicket, inImageScope, photoUpload, directPhotoUpload,
    stagePhoto, uploadSheet, uploadImage } = createUploadActions({ imageDirectory, filePrefix, phoneSecret, env, demoRelease, download, upload });
  // 物流查询的判定：鉴权、可见范围、运单与票标识。出站前判定一次，回包前再用最新文档判定一次，
  // 两处共用同一份规则，避免「前置通过、回包时已失权」这类时序各写一套。
  const dedicatedDemo = demoRelease?.functionName === 'sencheWarehouseDemo';
  const presentResult = createResultPresenter({ env, exportService, temporaryUrls, filePrefix, imageDirectory, report, inImageScope });
  const queryTracking = createTrackingAction({ tracking, http, quotaStore, env, report });
  return async function handle(event, context, web, readDocument, store) {
    const read = store?.read ?? defaultRead;
    const commit = store?.commit ?? defaultCommit;
    const { OPENID, APPID } = context;
    const { action, args = [] } = event || {};
    const route = routeRequest({ web, APPID, OPENID, action, args, env, demoRelease, validStorage, directPhotoUpload,
      sourceSha: event?.sourceSha, target: () => target(context), allowLegacyEnrollment });
    if (route.result) return route.result;
    const { projectedRead, webEnabled, stagingPhoto } = route;
    // 封存与发码的 CAS 重试耗尽必须回结构化待核实，不能落成通用错误通道
    let sealConflict = false;
    try {
      let phoneKey;
      const nativeIdentity = web ? null : memberKey(OPENID);
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const doc = readDocument && !web && projectedRead
          ? readDocument
          : await read(action, args, nativeIdentity, web ? memberKey(web.credential) : undefined);
        if (!doc || !Number.isSafeInteger(doc.revision) || doc.revision < 0) {
          return { ok: false, code: 'SETUP', message: '仓库尚未配置，请联系管理员' };
        }
        const write = { revision: doc.revision, commit, warehousePayloadLimit, report };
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
        if (web && !doc.principal && (!grant || grant.expires <= Date.now() || grant.kind !== (action === 'webLogin' ? 'code' : 'session'))) return webDenied();
        const identity = doc.principal?.identity || (web ? grant.identity : nativeIdentity);
        const userId = doc.principal?.userId || data.members[identity];
        const member = data.state.users.find(user => user.id === userId);
        doc.authorize?.(identity, userId, data.people?.phones?.[userId], webKey);
        const phoneDenied = doc.principal ? null : phoneAdmission(data, identity, member);
        const denied = phoneDenied;
        if (!doc.principal && (web || action === 'issueWebLogin') && (denied || member?.role !== 'admin')) return webDenied();
        if (['issueWebLogin', 'webLogin', 'webLogout'].includes(action)) {
          const result = await updateWebSession(action, data, identity, write);
          if (result === null) continue;
          return result;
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
          doc.authorize?.(identity, userId, phoneKey, webKey);
          if (!result.ok) return result;
          validateState(data.state);
          const payload = JSON.stringify(data);
          if (Buffer.byteLength(payload) > warehousePayloadLimit) return { ok: false, code: 'CAPACITY', message: '仓库容量不足，请联系管理员' };
          if (!await commit(doc.revision, payload)) continue;
          return result;
        }
        if (denied) return denied;
        data.state.userId = userId;
        if (doc.principal && (projectedRead || store))
          bindReadPrincipal(data.state, member, doc.principal);
        validateState(data.state);
        const writeScope = () => memberKey(JSON.stringify([target(context), APPID, identity, userId]));
        if (ONSITE_MANAGEMENT.has(action)) {
          if (!web || member?.role !== 'admin') return webDenied();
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
            scope, revision: doc.revision, commit, warehousePayloadLimit });
          if (result === null) continue;
          return result;
        }
        if (WORKFLOW_ACTIONS.has(action)) {
          return await runWorkflow({ action, args, web, workflow, workspaceId, userId, member, data, revision: doc.revision, writeScope });
        }
        if (web && PHONE_ADMIN_ACTIONS.has(action)) {
          const result = await updateAllowlist(action, args, web.phoneAllowlist, data, member, phoneSecret, write);
          if (result === null) continue;
          return result;
        }
        // 本轮的确认范围：建档动作在写库前逐项比对工作区、成员与已验证账号
        const scope = { id: workspaceId, memberId: userId, accountId: identity };
        if (action === EXPORT_READ || action === EXPORT_FILE) {
          return await runExport({ action, args, initial, member, data, doc, scope, exportService, exportJournal,
            demoRelease, secret: createEnv.SENCHE_WAREHOUSE_SIGNING_KEY || phoneSecret, read, webKey, web, report });
        }
        const scopeMismatch = (expected) => (sameScope(expected, scope) ? null : SCOPE_ERROR);
        function newAttachmentDenied(requestId) {
          if (createPaused(env)) return { ok: false, code: 'PAUSE', message: '建档已暂停，请联系管理员' };
          const previous = createRequestState(data, userId, requestId);
          if (previous.status !== 'pending' || previous.reason === 'unverifiable')
            return { ok: false, code: 'CONFLICT', message: '请先核对原提交编号' };
        }
        const uploadRequest = { initial, data, scope, scopeMismatch, newAttachmentDenied };
        if (stagingPhoto) return await stagePhoto(action, args, uploadRequest);
        const requestIdAt = () => (action === CREATE_REVIEW ? args[1] : args[0]);
        if ((action === CREATE_READ || action === CREATE_SEAL || action === CREATE_REVIEW) &&
          (typeof requestIdAt() !== 'string' || !REQUEST_ID.test(requestIdAt()))) {
          return { ok: false, code: 'ACTION', message: '缺少建档请求编号' };
        }
        if (action === CREATE_READ || action === CREATE_SEAL) {
          const result = await handleCreateReceipt(action, args, data, scope, write);
          if (result === null) { sealConflict = true; continue; }
          return result;
        }
        if (action === SAMPLE_QR) {
          const result = await getOrCreateSampleQr(args[0], data, id => sampleOpen(data, id, member), write);
          if (result === null) continue;
          return result;
        }
        // 物流查询：权限、可见范围、额度与同票租约都在占额度之前判定，拿到租约才出站。
        // 被拒绝的分支一律零写入、零出站，不消耗供应商调用；额度写在自己的额度文档里。
        if (action === TRACKING_QUERY) return await queryTracking(args[0], data, identity, read);
        if (action === 'uploadSampleSheet') return await uploadSheet(args, uploadRequest, member);
        if (action === 'uploadImage') return await uploadImage(args, OPENID, initial);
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
          const review = await reviewCreateRequest({ data, userId, fields: args[0], intent, requestId, createEnv, envId: context.ENV, env,
            scope, creating, reviewing, demoRelease, checkSheetUpload, checkCreateImages: () => checkImages(args[0], '', data.state, inImageScope, acceptsNewImage) });
          if ('ok' in review) return review;
          digest = review.digest;
        }
        const operation = detailOperation(action, args, identity, data.detailReceipts, writeScope);
        if (operation.result) return operation.result;
        const { detailOperationId, detailReceiptKey, detailDigest } = operation;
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
          if (Buffer.byteLength(payload, 'utf8') > warehousePayloadLimit) {
            return { ok: false, code: 'CAPACITY', message: '试点仓库已达容量上限，请联系管理员' };
          }
          if (!await commit(doc.revision, payload)) continue;
        }
        return await presentResult({ result, action, args, doc, web, creating, reviewing, scope, member, data, writeScope, envId: context.ENV });
      }
      if (sealConflict) return { ok: true, data: { status: 'pending', reason: 'conflict', code: 'CONFLICT' } };
      return { ok: false, code: 'CONFLICT', message: '仓库数据正在更新，请重试' };
    } catch (error) {
      if (error?.status === 401 || error?.status === 403) throw error;
      report('warehouse', error);
      return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' };
    }
  };
}

module.exports = { createHandler, configuredTarget, emptyWarehouse, errorResult, APP_ID, COLLECTION, DOCUMENT, WORKSPACE_ID, CREATE_PROTOCOL };
