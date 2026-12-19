const { cloudSettings, runtimeFunctionName, cloudInitOptions } = require('./config/env.ts');
const cloud = require('wx-server-sdk');
const https = require('node:https');
const { productionTarget, storageBucket, warehouseAction, actionName } = require('@senche/constants');
const { createHandler, configuredTarget, WORKSPACE_ID } = require('./handler');
const { createOnsitePlatform } = require('./onsite-platform.ts');
const { phoneAdmission } = require('./membership');
const { MAX_PHOTO_BYTES } = require('./storage/photo.ts');
const deployment = configuredTarget();
const runningFunction = runtimeFunctionName(process.env);
let cloudInitialized = false;
const workspaceId = WORKSPACE_ID;
let productionRelease;
try { productionRelease = require('./production-release.json'); }
catch { /* Source checkouts have no packaged release manifest. */ }
const sourceSha = productionRelease?.sourceSha ?? 'unversioned';

const { createPool } = require('@senche/database/database');
const { createGateway } = require('@senche/database/gateway');
const { sharedNativeAuth, sharedProfile } = require('@senche/database/shared-native-auth');
const { sharedCreate, supportsSharedCreate } = require('@senche/database/shared-create');
const { sharedWarehouseRead, supportsSharedRead } = require('@senche/database/shared-warehouse-read');
const { sharedMiniStage, supportsSharedMiniStage } = require('@senche/database/shared-mini-stage');
const { sharedNativePhoto } = require('@senche/database/shared-native-photo');
const { handleBusinessRequest } = require('@senche/database/bff');
const pgGateway = createGateway(createPool, workspaceId);
const { readWarehouse, commitWarehouse, exportJournal, quotaStore, catalog } = pgGateway;
const { createWorkflowService } = require('./cloudfunctions/sencheWarehouse/workflow/service');
const workflow = createWorkflowService(pgGateway.workflowStore);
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
// 编译后的适配层由 scripts/build-tracking.ts 装进部署包。未装入时物流查询按「服务未开通」处理，
// 不让一个可选能力把整个仓库云函数带崩。
let tracking = null;
try { tracking = require('./tracking'); }
catch (error) { console.error('senche.tracking.unavailable', error.code || error.name); }
let exportService;
try { exportService = require('./export'); }
catch (error) { console.error('senche.export.unavailable', error.code || error.name); }
const onsite = createOnsitePlatform({ catalog, deployment, runningFunction, readWarehouse, commitWarehouse, phoneAdmission,
  contract: require('./cloudfunctions/sencheWarehouse/workflow/onsite-definition'),
  createCos(credentials) { const COS = require('cos-nodejs-sdk-v5'); return new COS(credentials); } });
const cloudEnv = (context) => context.ENV || cloudSettings.cloudEnvironment;
const onsiteTargetMatches = () => onsite && cloudEnv(cloud.getWXContext()) === onsite.envId;
const handler = createHandler({
  exportService, exportJournal, workflow, warehousePayloadLimit: Infinity,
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
  tracking,
  http: sendJson,
  quotaStore,
  target(context) {
    return { ...deployment, envId: context.ENV || '' };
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
  phoneSecret: cloudSettings.phoneSecret,
  filePrefix: cloudSettings.storagePrefix,
  report(stage, error) { console.error(stage, error.code || error.errCode || error.name); },
});
// The dedicated publisher uses this event entry and its own storage execution role.
const publishOnsite = async (event) => {
  if (!onsite || runningFunction !== onsite.publisher || !onsiteTargetMatches()) {
    return { ok: false, code: 'TARGET', message: '现场发布函数目标不一致。' };
  }
  if (event?.action === 'onsite.activate' && !cloudSettings.onsiteActivation) {
    return { ok: false, code: 'ONSITE_SETUP', message: '此环境尚未启用现场流程。' };
  }
  if (!['onsite.listReleases','onsite.saveDraft','onsite.publish','onsite.activate'].includes(event?.action))
    return {ok:false,status:403,code:'FORBIDDEN',message:'没有此操作权限'};
  return handleBusinessRequest(pgGateway,{action:event.action,args:[event.input]},
    {client:'web',accessToken:event.credential},()=>onsite.manage(workspaceId,event.action,event.input,event.credential));
};
const uploadAttachment=async(path,bytes)=>(await cloud.uploadFile({cloudPath:path,fileContent:bytes})).fileID;
const excelFiles={workspaceId,secret:cloudSettings.warehouseSigningKey||'',upload:uploadAttachment,
  async url(fileId){const r=await cloud.getTempFileURL({fileList:[{fileID:fileId,maxAge:300}]});const f=r.fileList?.[0];if(f?.status!==0||!f.tempFileURL)throw new Error('Excel download unavailable');return f.tempFileURL;}};
// wx-server-sdk supplies the caller identity. Private PG storage uses the
// same server-side CloudBase client and credential as the Web gateway.
let privateStorage;
function storageClient() {
  if (!cloudSettings.cloudBaseApiKey) throw new Error('Cloud storage unavailable');
  privateStorage ??= require('@cloudbase/node-sdk').init({
    env: productionTarget.envId, region: 'ap-shanghai', accessKey: cloudSettings.cloudBaseApiKey,
  });
  return privateStorage;
}
const sharedStorage = {
  bucket: storageBucket,
  physicalBucket: process.env.SENCHE_ATTACHMENT_BUCKET,
  get secret() { return cloudSettings.warehouseSigningKey ?? cloudSettings.phoneSecret ?? ''; },
  async download(fileID) {
    const { fileContent } = await storageClient().downloadFile({ fileID });
    if (!Buffer.isBuffer(fileContent)) throw new Error('Cloud file unavailable');
    return fileContent;
  },
  async upload(cloudPath, fileContent) {
    return (await storageClient().uploadFile({ cloudPath, fileContent })).fileID;
  },
  async url(fileId) {
    const url = (await signPhotoUrls([fileId])).get(fileId);
    if (!url) throw new Error('Excel download unavailable');
    return url;
  },
};
async function signPhotoUrls(fileIds) {
  const reply = await storageClient().getTempFileURL({ fileList: fileIds.map(fileID => ({ fileID, maxAge: 300 })) });
  return new Map(reply.fileList.filter(file => ['SUCCESS', 0, '0'].includes(file.code) && file.tempFileURL).map(file => [file.fileID, file.tempFileURL]));
}
const main = (event) => {
  if (runningFunction === 'sencheOnsitePublisher') return publishOnsite(event);
  const wxContext = cloud.getWXContext();
  const context = { ...wxContext, ENV: cloudEnv(wxContext) };
  if (event?.httpMethod) return { statusCode: 404, body: '' };
  if (context.APPID !== productionTarget.appId) return {ok:false,status:401,code:'IDENTITY',message:'微信身份校验失败'};
  if (context.ENV && context.ENV !== productionTarget.envId) {
    return { ok: false, status: 403, code: 'TARGET', message: '仓库云环境不一致' };
  }
  const credentials = {
    client:'miniprogram',excelFiles,uploadAttachment,openId:context.OPENID,unionId:context.UNIONID,
    appId:context.APPID,workspace:workspaceId,phoneSecret:cloudSettings.phoneSecret,
  };
  if (['auth.mpSession','auth.inviteRedeem','joinStatus','issueWebLogin'].includes(event?.action))
    return sharedNativeAuth(event.action === 'joinStatus' ? 'auth.mpSession' : event.action,event.args ?? [],credentials,workspaceId,cloudSettings.cloudBaseApiKey);
  if (['profile.get','profile.update'].includes(event?.action))
    return sharedProfile(event.action,event.args ?? [],credentials,workspaceId,cloudSettings.cloudBaseApiKey);
  if (event?.action === 'auth.logout') return { ok: true, data: {} };
  if (['reserveSamplePhoto', 'finalizeSamplePhoto'].includes(event?.action))
    return sharedNativePhoto(event, credentials, workspaceId, cloudSettings.cloudBaseApiKey, cloudSettings.phoneSecret, sharedStorage);
  if (supportsSharedCreate(context.ENV || '', event))
    return sharedCreate(event,credentials,workspaceId,cloudSettings.cloudBaseApiKey,
      (read,commit) => handler(event,context,undefined,undefined,{read,commit}));
  if (supportsSharedMiniStage(context.ENV || '', event?.action))
    return sharedMiniStage(event, credentials, workspaceId, cloudSettings.cloudBaseApiKey, cloudSettings.phoneSecret, fetch, sharedStorage, signPhotoUrls);
  if (supportsSharedRead(context.ENV || '',event?.action,event?.args))
    return sharedWarehouseRead(event,credentials,workspaceId,cloudSettings.cloudBaseApiKey,doc=>handler(event,context,undefined,doc));
  return handleBusinessRequest(pgGateway,{...event,args:event?.args??[]},credentials,()=>handler(event,context));
};

function invoke(operation, event) {
  if (!cloudInitialized) {
    try {
      cloud.init(cloudInitOptions(cloud.DYNAMIC_CURRENT_ENV));
      cloudInitialized = true;
      console.log('cloud.init.ready', JSON.stringify({ region: 'ap-shanghai', sourceSha,
        cloudbaseApiKey: Boolean(cloudSettings.cloudBaseApiKey) }));
    } catch (error) {
      const e = error || {};
      console.error('cloud.init.error', e.code || e.errCode || e.name || 'unknown', sourceSha);
      throw error;
    }
  }
  return pgGateway.run(() => operation(event));
}
exports.publishOnsite = event => invoke(publishOnsite, event);
const logger = require('pino')({ base: { service: 'sencheWarehouse', sourceSha } });
const knownActions = new Set([...Object.values(warehouseAction), ...Object.values(actionName)]);
exports.main = async (event, context) => {
  const start = Date.now();
  const traceId = context?.request_id || require('node:crypto').randomUUID();
  function report(code, status) {
    const action = knownActions.has(event?.action) ? event.action : 'unknown';
    logger[status >= 500 ? 'error' : 'warn']({
      event: 'request.failed', action, traceId,
      status, code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'UNKNOWN',
      durationMs: Date.now() - start,
    });
  }
  try {
    const result = await invoke(main, event);
    if (result?.ok !== false) return result;
    report(result.code, Number.isInteger(result.status) ? result.status : null);
    return { ...result, traceId };
  } catch (error) {
    report('INTERNAL_ERROR', 500);
    throw error;
  }
};
