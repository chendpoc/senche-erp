const cloud = require('wx-server-sdk');
const { createHandler, configuredTarget } = require('./handler');
const demoRelease = require('./demo-release.json');
const deployment = demoRelease || configuredTarget();
const runningFunction = process.env.SCF_FUNCTIONNAME;
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const database = cloud.database();
const collection = () => database.collection(deployment.collection);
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
