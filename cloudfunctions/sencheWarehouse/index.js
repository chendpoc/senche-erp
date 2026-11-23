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
const handler = createHandler({
  demoRelease,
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
