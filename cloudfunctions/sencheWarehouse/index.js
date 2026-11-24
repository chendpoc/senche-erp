const cloud = require('wx-server-sdk');
const https = require('node:https');
const { createHandler, configuredTarget } = require('./handler');
const { MAX_PHOTO_BYTES } = require('./photo-upload');
const demoRelease = require('./demo-release.json');
const deployment = demoRelease || configuredTarget();
const runningFunction = process.env.SCF_FUNCTIONNAME;
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const database = cloud.database();
const collection = () => database.collection(deployment.collection);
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
const handler = createHandler({
  demoRelease,
  tracking,
  http: sendJson,
  imageDirectory: demoRelease ? demoRelease.imageDirectory : undefined,
  target(context) {
    if (!demoRelease) return { ...deployment, envId: context.ENV || '' };
    return { ...demoRelease, appId: context.APPID, envId: context.ENV, functionName: runningFunction };
  },
  async read() {
    const { data } = await collection().where({ _id: deployment.document }).limit(1).get();
    return data[0];
  },
  async commit(revision, payload) {
    const { stats } = await collection().where({ _id: deployment.document, revision }).update({
      data: { payload, revision: revision + 1, bootstrapOpenId: database.command.remove() },
    });
    return stats.updated === 1;
  },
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
  async temporaryUrls(fileList) {
    const result = await cloud.getTempFileURL({ fileList });
    const urls = new Map(result.fileList.map((item) => [item.fileID, item.tempFileURL]));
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
exports.main = (event) => {
  if (!demoRelease && (runningFunction === 'sencheWarehouseDemo' || deployment.functionName === 'sencheWarehouseDemo')) {
    return { ok: false, code: 'TARGET', message: '演示云函数缺少固定部署包' };
  }
  return handler(event, cloud.getWXContext());
};
