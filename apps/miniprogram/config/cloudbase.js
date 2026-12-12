// Public identifiers only. Never put API keys or other credentials here.
const target = require('./target-contract.json');
let release;
try {
  release = require('./generated/cloud-release.js');
} catch {
  // A fresh checkout or an incomplete package must not connect to any cloud function.
}
const pinned = /^[a-f0-9]{40}$/.test(release?.sourceSha || '');
const validServer = /^https:\/\//.test(release?.apiOrigin || '') || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(release?.apiOrigin || '');
const validWorkspace = /^[a-f0-9]{16}$/.test(release?.workspaceId || '');
const transport = release?.transport === 'cloud' ? 'cloud' : 'http';
const validTransport = release?.transport === undefined || release.transport === 'cloud' || release.transport === 'http';
const validProduction = validTransport && pinned && release?.mode === 'production' && validServer && validWorkspace &&
  release.appId === target.appId && release.envId === target.envId && release.functionName === target.functionName;

module.exports = validProduction ? {
  appId: target.appId,
  envId: target.envId,
  functionName: target.functionName,
  apiOrigin: release.apiOrigin,
  workspaceId: release.workspaceId,
  mode: 'production',
  sourceSha: release.sourceSha,
  transport,
} : { mode: 'unprepared', transport: 'http' };
