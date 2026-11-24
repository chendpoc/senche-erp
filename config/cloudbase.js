// Public identifiers only. Never put API keys or other credentials here.
const demo = {
  appId: 'wxdbd4937796c689f8',
  envId: 'cloud1-d1gwqdgc1e2160a77',
  functionName: 'sencheWarehouseDemo',
  collection: 'senche_demo_warehouse',
  document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};
let release;
try {
  release = require('./generated/cloud-release.js');
} catch {
  // A fresh checkout or an incomplete package must not connect to any cloud function.
}
const pinned = /^[a-f0-9]{40}$/.test(release?.sourceSha || '');
const validDemo = pinned && release.mode === 'demo' &&
  Object.keys(demo).every((key) => release[key] === demo[key]);
const validProduction = pinned && release.mode === 'production' &&
  release.appId === demo.appId && release.envId === demo.envId && release.functionName === 'sencheWarehouse';

module.exports = validDemo ? { ...demo, mode: 'demo', sourceSha: release.sourceSha } :
  validProduction ? { appId: demo.appId, envId: demo.envId, functionName: release.functionName, mode: 'production' } :
  { ...demo, mode: 'unprepared' };
