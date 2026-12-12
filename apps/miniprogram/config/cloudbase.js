// Public identifiers only. Never put API keys or other credentials here.
const target = require('./target-contract.json');
let release;
try {
  release = require('./generated/cloud-release.js');
} catch {
  // A fresh checkout or an incomplete package must not connect to any cloud function.
}
const pinned = /^[a-f0-9]{40}$/.test(release?.sourceSha || '');
const validWorkspace = /^[a-f0-9]{16}$/.test(release?.workspaceId || '');
const validProduction = pinned && release?.mode === 'production' && validWorkspace &&
  release.appId === target.appId && release.envId === target.envId && release.functionName === target.functionName;

module.exports = validProduction ? {
  appId: target.appId,
  envId: target.envId,
  functionName: target.functionName,
  adminUrl: target.adminUrl,
  workspaceId: release.workspaceId,
  mode: 'production',
  sourceSha: release.sourceSha,
} : { mode: 'unprepared' };
