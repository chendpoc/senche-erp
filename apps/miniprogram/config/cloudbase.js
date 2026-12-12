// Public identifiers only. Never put API keys or other credentials here.
const target = require('./target-contract.json');
const demo = {
  appId: target.appId,
  envId: target.envId,
  functionName: 'sencheWarehouseDemo',
  collection: 'senche_demo_warehouse',
  document: 'demo-20261123',
  imageDirectory: 'senche-demo/20261123/',
};
const productionEnvId = target.envId;
let release;
try {
  release = require('./generated/cloud-release.js');
} catch {
  // A fresh checkout or an incomplete package must not connect to any cloud function.
}
const pinned = /^[a-f0-9]{40}$/.test(release?.sourceSha || '');
const validServer = /^https:\/\//.test(release?.apiOrigin || '') || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(release?.apiOrigin || '');
const validWorkspace = /^[a-f0-9]{16}$/.test(release?.workspaceId || '');
// Transport is chosen at build time. Anything other than the two known values is ignored so a typo can never
// silently move traffic onto the cloud-function channel.
const transport = release?.transport === 'cloud' ? 'cloud' : 'http';
const validTransport = release?.transport === undefined || release.transport === 'cloud' || release.transport === 'http';
const validDemo = validTransport && pinned && release.mode === 'demo' && validServer && validWorkspace &&
  Object.keys(demo).every((key) => release[key] === demo[key]);
const validProduction = validTransport && pinned && release.mode === 'production' && validServer && validWorkspace &&
  release.appId === target.appId && release.envId === productionEnvId && release.functionName === target.functionName;

module.exports = validDemo ? { ...demo, apiOrigin: release.apiOrigin, workspaceId: release.workspaceId, mode: 'demo', sourceSha: release.sourceSha, transport } :
  validProduction ? { appId: demo.appId, envId: productionEnvId, functionName: release.functionName,
    apiOrigin: release.apiOrigin, workspaceId: release.workspaceId, mode: 'production', transport } :
  { ...demo, mode: 'unprepared', transport: 'http' };
