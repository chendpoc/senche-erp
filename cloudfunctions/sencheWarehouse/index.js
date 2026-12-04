const cloud = require('wx-server-sdk');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { createHandler, configuredTarget, WORKSPACE_ID } = require('./handler');
const { createOnsitePlatform } = require('./onsite-platform.ts');
const { phoneAdmission } = require('./membership');
const { MAX_PHOTO_BYTES } = require('./photo-upload');
const demoRelease = require('./demo-release.json');
const deployment = demoRelease || configuredTarget();
const runningFunction = process.env.SCF_FUNCTIONNAME;
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const database = cloud.database();
const collection = () => database.collection(deployment.collection);
// 物流额度存在独立集合的独立文档里，用该文档自己的 revision CAS 提交（方案评审稿：
// 限流记录放在仅服务端可读写的集合，供应商调用在原仓库文档的提交及冲突重试循环之外）。
// 集合尚未开通时不注入额度存储，handler 按「未开通」拒绝出站，不会静默跳过限流。
const quotaCollectionName = String(process.env.SENCHE_TRACKING_QUOTA_COLLECTION || '').trim();
const quotaDocumentId = String(process.env.SENCHE_TRACKING_QUOTA_DOCUMENT || 'trackingQuota').trim();
function createQuotaStore(quotaCollection, documentId) {
  return {
    // 文档不存在等价于还没有任何额度占用：revision 0，交给第一次放行用 add 建文档
    async read() {
      const { data } = await quotaCollection.where({ _id: documentId }).limit(1).get();
      const row = data[0];
      if (!row) return { revision: 0, quota: null };
      if (row.revision === 0) throw new Error('invalid persisted quota revision');
      return { revision: row.revision, quota: row.quota };
    },
    async commit(revision, quota) {
      if (revision === 0) {
        // 并发首建只有一个能赢，输的一方重读后基于 revision 1 重新判定
        try { await quotaCollection.add({ data: { _id: documentId, revision: 1, quota } }); return true; }
        catch { return false; }
      }
      const { stats } = await quotaCollection.where({ _id: documentId, revision }).update({
        data: { quota: database.command.set(quota), revision: revision + 1 },
      });
      return stats.updated === 1;
    },
  };
}
const quotaStore = quotaCollectionName ? createQuotaStore(database.collection(quotaCollectionName), quotaDocumentId) : null;
const workflowCollection = process.env.SENCHE_WORKFLOW_COLLECTION;
const allowedWorkflowCollection = demoRelease ? 'senche_demo_workflows' : 'senche_erp_workflows';
const workflow = workflowCollection === allowedWorkflowCollection ? configuredWorkflow(workflowCollection) : null;
function configuredWorkflow(name) {
  const { createWorkflowService } = require('./cloudfunctions/sencheWarehouse/workflow/service');
  const { createCloudbaseWorkflowStore } = require('./cloudfunctions/sencheWarehouse/workflow/cloudbase-store');
  const { createApprovalCommit } = require('./cloudfunctions/sencheWarehouse/workflow/approval-commit');
  const commitApproval = createApprovalCommit(database, deployment.collection, deployment.document, name);
  return createWorkflowService(createCloudbaseWorkflowStore(database.collection(name), commitApproval));
}
function readPhotoUrl(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 5000 }, async (response) => {
      if (response.statusCode !== 200 || Number(response.headers['content-length']) > MAX_PHOTO_BYTES) {
        response.destroy();
        resolve(null);
        return;
      }
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of response) {
          size += chunk.length;
          if (size > MAX_PHOTO_BYTES) { response.destroy(); resolve(null); return; }
          chunks.push(chunk);
        }
        resolve(Buffer.concat(chunks, size));
      } catch (error) { reject(error); }
    });
    request.on('timeout', () => request.destroy(new Error('photo download timed out')));
    request.on('error', reject);
  });
}
// 物流出站传输：只走 https、不跟随重定向、回包限制体积。超时、状态码与 JSON 解码归适配层的请求层，
// 这里只负责把回包原样带回去；与 readPhotoUrl 一样，本文件是部署接线点，适配层自身不发网络请求。
const TRACKING_TIMEOUT_MS = 8000;
const MAX_TRACKING_BYTES = 256 * 1024;
function sendJson({ url, method, body, contentType }) {
  return new Promise((resolve, reject) => {
    let endpoint;
    // 端点来自适配层常量，仍在这里显式拒掉坏 URL：出错交给请求层归类成上游失败
    try { endpoint = new URL(url); }
    catch { reject(Object.assign(new Error('invalid tracking endpoint'), { code: 'EINVALIDURL' })); return; }
    const request = https.request(endpoint, {
      method,
      headers: { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body) },
      timeout: TRACKING_TIMEOUT_MS,
    }, async (response) => {
      const chunks = [];
      let size = 0;
      try {
        for await (const chunk of response) {
          size += chunk.length;
          // 超限不把半个报文当解析输入：用状态 0 报给请求层，由它归类成上游失败
          if (size > MAX_TRACKING_BYTES) { response.destroy(); resolve({ status: 0, body: '' }); return; }
          chunks.push(chunk);
        }
        resolve({ status: Number(response.statusCode) || 0, body: Buffer.concat(chunks, size).toString('utf8') });
      } catch (error) { reject(error); }
    });
    request.on('timeout', () => request.destroy(Object.assign(new Error('tracking request timed out'), { code: 'ETIMEDOUT' })));
    request.on('error', reject);
    request.end(body);
  });
}
// 编译后的适配层由 scripts/build-tracking.mts 装进部署包。未装入时物流查询按「服务未开通」处理，
// 不让一个可选能力把整个仓库云函数带崩。
let tracking = null;
try { tracking = require('./tracking'); }
catch (error) { console.error('senche.tracking.unavailable', error.code || error.name); }
let exportService;
try { exportService = require('./export'); }
catch (error) { console.error('senche.export.unavailable', error.code || error.name); }
const exportJournal = {
  async read(key) {
    const { data } = await collection().where({ _id: key }).limit(1).get();
    return data[0] || null;
  },
  async insert(key, record) {
    try {
      await collection().add({ data: { _id: key, kind: 'sample-export', ...record } });
      return record;
    } catch (error) {
      const found = await this.read(key);
      if (!found) throw error;
      return found;
    }
  },
};
async function readWarehouse() {
  const { data } = await collection().where({ _id: deployment.document }).limit(1).get();
  return data[0];
}
async function commitWarehouse(revision, payload) {
  const { stats } = await collection().where({ _id: deployment.document, revision }).update({
    data: { payload, revision: revision + 1, bootstrapOpenId: database.command.remove() },
  });
  return stats.updated === 1;
}
const onsite = createOnsitePlatform({ database, deployment, demoRelease, runningFunction, readWarehouse, commitWarehouse, phoneAdmission,
  contract: require('./cloudfunctions/sencheWarehouse/workflow/onsite-definition'),
  createCos(credentials) { const COS = require('cos-nodejs-sdk-v5'); return new COS(credentials); } });
const cloudEnv = (context) => context.ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE;
const onsiteTargetMatches = () => onsite && cloudEnv(cloud.getWXContext()) === onsite.envId;
const workspaceId = demoRelease
  ? createHash('sha256').update(JSON.stringify([demoRelease.appId, demoRelease.envId, demoRelease.functionName, demoRelease.collection, demoRelease.document])).digest('hex').slice(0, 16)
  : WORKSPACE_ID;

const handler = createHandler({
  exportService, exportJournal, workflow,
  onsite: onsite && { ...onsite, loadRelease(workspace, releaseId) {
    if (runningFunction !== deployment.functionName || !onsiteTargetMatches()) throw new Error('现场流程目标不一致');
    return onsite.loadRelease(workspace, releaseId);
  } },
  publishOnsite: onsite && (async (event) => {
    if (runningFunction !== deployment.functionName || !onsiteTargetMatches()) {
      return { ok: false, code: 'ONSITE_SETUP', message: '现场发布目标不一致。' };
    }
    const { result } = await cloud.callFunction({ name: onsite.publisher, data: event });
    return result && typeof result.ok === 'boolean' ? result : { ok: false, code: 'ONSITE_SETUP', message: '未收到发布函数回执。' };
  }),
  demoRelease,
  tracking,
  http: sendJson,
  quotaStore,
  imageDirectory: demoRelease ? demoRelease.imageDirectory : undefined,
  target(context) {
    if (!demoRelease) return { ...deployment, envId: context.ENV || '' };
    return { ...demoRelease, appId: context.APPID, envId: context.ENV, functionName: runningFunction };
  },
  read: readWarehouse,
  commit: commitWarehouse,
  async upload(path, fileContent) {
    return (await cloud.uploadFile({ cloudPath: path, fileContent })).fileID;
  },
  async download(fileID) {
    const { fileList } = await cloud.getTempFileURL({ fileList: [{ fileID, maxAge: 60 }] });
    const file = fileList.find((item) => item.fileID === fileID);
    if (file?.status !== 0 || !file.tempFileURL) return null;
    // Only use the platform-issued URL. Do not follow redirects or accept a client-provided URL.
    return readPhotoUrl(file.tempFileURL);
  },
  async temporaryUrls(fileList, maxAge) {
    const files = maxAge ? fileList.map(fileID => ({ fileID, maxAge })) : fileList;
    const result = await cloud.getTempFileURL({ fileList: files });
    const urls = new Map(result.fileList.filter((item) => item.status === 0).map((item) => [item.fileID, item.tempFileURL]));
    return fileList.map((id) => urls.get(id) || '');
  },
  async getPhoneNumber(code) {
    const result = await cloud.openapi.phonenumber.getPhoneNumber({ code });
    return result.phoneInfo;
  },
  phoneSecret: process.env.SENCHE_PHONE_BINDING_SECRET,
  filePrefix: process.env.SENCHE_STORAGE_PREFIX,
  report(stage, error) { console.error(stage, error.code || error.errCode || error.name); },
});
// The dedicated publisher uses this event entry and its own storage execution role.
exports.publishOnsite = async (event) => {
  if (!onsite || runningFunction !== onsite.publisher || !onsiteTargetMatches() ||
      (demoRelease && event?.sourceSha !== demoRelease.sourceSha)) {
    return { ok: false, code: 'TARGET', message: '现场发布函数目标不一致。' };
  }
  if (event?.action === 'onsite.activate' && process.env.SENCHE_ONSITE_ACTIVATION !== '1') {
    return { ok: false, code: 'ONSITE_SETUP', message: '此环境尚未启用现场流程。' };
  }
  return await onsite.manage(workspaceId, event?.action, event?.input, event?.credential);
};
exports.main = (event) => {
  if (['sencheOnsitePublisher', 'sencheOnsitePublisherDemo'].includes(runningFunction)) return exports.publishOnsite(event);
  if (!demoRelease && (runningFunction === 'sencheWarehouseDemo' || deployment.functionName === 'sencheWarehouseDemo')) {
    return { ok: false, code: 'TARGET', message: '演示云函数缺少固定部署包' };
  }
  const context = cloud.getWXContext();
  if (event?.httpMethod) {
    const { adminHttp, adminUrl } = require('./admin/http');
    if ((process.env.SENCHE_ADMIN_URL ?? (demoRelease ? adminUrl : '')) !== adminUrl) return { statusCode: 404, body: '' };
    return adminHttp(adminUrl, (command, web) => handler(
      { ...command, sourceSha: demoRelease?.sourceSha }, { APPID: deployment.appId, ENV: context.ENV || process.env.TCB_ENV || process.env.SCF_NAMESPACE }, { ...web, phoneAllowlist: require('./admin/phone-allowlist'),
        demoPassword: demoRelease?.functionName === 'sencheWarehouseDemo' && demoRelease.collection === 'senche_demo_warehouse' && demoRelease.document === 'demo-20261123'
          ? require('./admin/demo-password') : null }
    ))(event);
  }
  return handler(event, context);
};
