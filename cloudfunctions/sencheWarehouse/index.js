const { cloudSettings, runtimeFunctionName, cloudInitOptions } = require('./config/env.ts');
const cloud = require('wx-server-sdk');
const https = require('node:https');
const { createHash } = require('node:crypto');
const { createHandler, configuredTarget, WORKSPACE_ID, APP_ID } = require('./handler');
const { createOnsitePlatform } = require('./onsite-platform.ts');
const { phoneAdmission } = require('./membership');
const { MAX_PHOTO_BYTES } = require('./storage/photo.ts');
const demoRelease = require('./demo-release.json');
const deployment = demoRelease || configuredTarget();
const runningFunction = runtimeFunctionName(process.env, demoRelease);
let cloudInitialized = false;
const workspaceId = demoRelease
  ? createHash('sha256').update(JSON.stringify([demoRelease.appId, demoRelease.envId, demoRelease.functionName, demoRelease.collection, demoRelease.document])).digest('hex').slice(0, 16)
  : WORKSPACE_ID;

const { createPool } = require('./postgres/database.js');
const { createGateway } = require('./postgres/gateway.js');
const { forwardBridgeLogin, isBridgeLogin } = require('./postgres/bridge-client.js');
const { exchangeSession, isExchange } = require('./postgres/auth-exchange.js');
const { sharedMpAuth, supportsSharedMpAuth } = require('./postgres/shared-mp-auth.js');
const { sharedWebSession, supportsSharedWebSession } = require('./postgres/shared-web-session.js');
const { sharedCreate, supportsSharedCreate } = require('./postgres/shared-create.js');
const { sharedWarehouseRead, supportsSharedRead } = require('./postgres/shared-warehouse-read.js');
const { sharedMiniStage, supportsSharedMiniStage } = require('./postgres/shared-mini-stage.js');
const { handleBusinessRequest } = require('./postgres/bff.js');
const { createWechatPhoneService } = require('./postgres/wechat-phone.js');
const pgGateway = createGateway(createPool, workspaceId);
// 手机号只走微信官方 HTTPS 路线：云调用在当前运行时拿不到可用的微信 OpenAPI 凭据。
// 模块级实例让 access_token 缓存跨授权复用；日志只带阶段、错误码与耗时。
const wechatPhone = createWechatPhoneService({
  appId: APP_ID,
  appSecret: () => cloudSettings.wechatAppSecret,
  log(stage, details) { console.log('wechat.phone.' + stage, JSON.stringify(details)); },
});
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
const onsite = createOnsitePlatform({ catalog, deployment, demoRelease, runningFunction, readWarehouse, commitWarehouse, phoneAdmission,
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
    return wechatPhone.getPhoneNumber(code);
  },
  phoneSecret: cloudSettings.phoneSecret,
  filePrefix: cloudSettings.storagePrefix,
  report(stage, error) { console.error(stage, error.code || error.errCode || error.name); },
});
// The dedicated publisher uses this event entry and its own storage execution role.
const publishOnsite = async (event) => {
  if (!onsite || runningFunction !== onsite.publisher || !onsiteTargetMatches() ||
      (demoRelease && event?.sourceSha !== demoRelease.sourceSha)) {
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
const main = (event) => {
  if (['sencheOnsitePublisher', 'sencheOnsitePublisherDemo'].includes(runningFunction)) return publishOnsite(event);
  if (!demoRelease && (runningFunction === 'sencheWarehouseDemo' || deployment.functionName === 'sencheWarehouseDemo')) {
    return { ok: false, code: 'TARGET', message: '演示云函数缺少固定部署包' };
  }
  const wxContext = cloud.getWXContext();
  const context = { ...wxContext, ENV: cloudEnv(wxContext) };
  if (event?.httpMethod) {
    if (context.OPENID || (demoRelease && (context.ENV !== demoRelease.envId || runningFunction !== demoRelease.functionName)))
      return {statusCode:403,body:''};
    const { adminHttp, adminUrl } = require('./admin/http');
    if ((cloudSettings.adminUrl ?? (demoRelease ? adminUrl : '')) !== adminUrl) return { statusCode: 404, body: '' };
    return adminHttp(adminUrl, (command, web) => handleBusinessRequest(pgGateway,command,{
      client:'web',excelFiles,uploadAttachment,accessToken:web.credential,refreshToken:web.refreshCredential,rateKey:web.rateKey,
      phoneSecret:cloudSettings.phoneSecret,
    },()=>handler({...command,sourceSha:demoRelease?.sourceSha},
      {APPID:deployment.appId,ENV:context.ENV || cloudSettings.cloudEnvironment},web)))(event);
  }
  if (context.APPID !== APP_ID) return {ok:false,status:401,code:'IDENTITY',message:'微信身份校验失败'};
  if (demoRelease && (context.ENV !== demoRelease.envId || runningFunction !== demoRelease.functionName ||
      event?.sourceSha !== demoRelease.sourceSha))
    return {ok:false,status:403,code:'TARGET',message:'演示云函数版本或目标不一致'};
  if (event?.action === 'checkRelease') return handler(event,context);
  const credentials = {
    client:'miniprogram',excelFiles,uploadAttachment,openId:context.OPENID,unionId:context.UNIONID,accessToken:event?.access_token,
    phoneSecret:cloudSettings.phoneSecret,
    getPhoneNumber: code => wechatPhone.getPhoneNumber(code),
  };
  // Token exchange is deliberately independent of the demo release marker: it is the transport that keeps the
  // mini program reachable when no filed custom domain exists. It requires the CloudRun origin and bridge key.
  if (isExchange(event?.action) && cloudSettings.cloudRunOrigin && cloudSettings.bridgeSigningKey)
    return exchangeSession(event.action,event.args ?? [],credentials,context.APPID,
      cloudSettings.cloudRunOrigin,cloudSettings.bridgeSigningKey);
  if (supportsSharedMiniStage(context.ENV || '', event?.action))
    return sharedMiniStage(event, credentials, workspaceId, cloudSettings.cloudBaseApiKey, cloudSettings.phoneSecret);
  if (demoRelease && cloudSettings.cloudRunWebLogin && supportsSharedWebSession(demoRelease.envId,event?.action,'miniprogram'))
    return sharedWebSession(event.action,credentials,workspaceId,cloudSettings.cloudBaseApiKey);
  if (demoRelease && cloudSettings.cloudRunAuthBridge && isBridgeLogin(event?.action))
    return forwardBridgeLogin(event.action,event.args ?? [],credentials,context.APPID,
      cloudSettings.cloudRunOrigin,cloudSettings.bridgeSigningKey);
  if (demoRelease && supportsSharedMpAuth(demoRelease.envId,event?.action))
    return sharedMpAuth(event.action,event.args??[],credentials,workspaceId,cloudSettings.cloudBaseApiKey);
  if (demoRelease && supportsSharedCreate(demoRelease.envId,event))
    return sharedCreate(event,credentials,workspaceId,cloudSettings.cloudBaseApiKey,
      (read,commit)=>handler(event,context,undefined,undefined,{read,commit}));
  if (supportsSharedRead(context.ENV || '',event?.action,event?.args))
    return sharedWarehouseRead(event,credentials,workspaceId,cloudSettings.cloudBaseApiKey,doc=>handler(event,context,undefined,doc));
  return handleBusinessRequest(pgGateway,{...event,args:event?.args??[]},credentials,()=>handler(event,context));
};

function invoke(operation, event) {
  if (!cloudInitialized) {
    try {
      cloud.init(cloudInitOptions(cloud.DYNAMIC_CURRENT_ENV));
      cloudInitialized = true;
      console.log('cloud.init.ready', JSON.stringify({ region: 'ap-shanghai', cloudbaseApiKey: Boolean(process.env.CLOUDBASE_APIKEY) }));
    } catch (error) {
      const e = error || {};
      console.error('cloud.init.error', e.code || e.errCode || e.name || 'unknown');
      throw error;
    }
  }
  return pgGateway.run(() => operation(event));
}
exports.publishOnsite = event => invoke(publishOnsite, event);
exports.main = event => invoke(main, event);
