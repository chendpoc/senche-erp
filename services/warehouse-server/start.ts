import { environmentKey, productionTarget, workspaceIdFrom } from '@senche/constants';
import { createBridgeHandler } from './bridge-http.ts';
import { exchangeBridgeAssertion } from './postgres/bridge.ts';
import { adminHttp } from './assets/http.js';
import { fileURLToPath } from 'node:url';
import { createAdminHandler } from './admin.ts';
import { databaseReady, warehouseServer } from './server.ts';

import { sharedWebSession, supportsSharedWebSession } from './postgres/shared-web-session.ts';
import { sharedWebAllowlist, supportsSharedWebAllowlist } from './postgres/shared-web-allowlist.ts';
import { sharedWebSnapshot } from './postgres/shared-web-snapshot.ts';
import { targetEnvironment } from './postgres/shared-rpc.ts';

const workspace = workspaceIdFrom(process.env);
const key = process.env[environmentKey.cloudbaseApiKey];
const base = process.env[environmentKey.adminUrl] ?? productionTarget.previewAdminUrl;
if (![productionTarget.previewAdminUrl, productionTarget.adminUrl].includes(base))
  throw new Error('Unexpected warehouse admin URL');
const handler = createAdminHandler({
  adminHttp, base,
  directory: fileURLToPath(new URL('./assets/', import.meta.url)),
  async invoke(command, web) {
    const credentials = { client: 'web' as const, accessToken: web.credential, refreshToken: web.refreshCredential,
      phoneSecret: process.env[environmentKey.phoneBindingSecret] };
    if (supportsSharedWebSession(targetEnvironment, command.action, 'web'))
      return sharedWebSession(command.action, credentials, workspace, key);
    if (command.action === 'getSnapshot') return sharedWebSnapshot(command.args, credentials, workspace, key);
    if (supportsSharedWebAllowlist(targetEnvironment, command.action))
      return sharedWebAllowlist(command.action, command.args, credentials, workspace, key);
    return { ok: false, status: 501, code: 'PREVIEW_ACTION_UNAVAILABLE', message: '当前预览尚未开放此操作' };
  },
});
const bridge = createBridgeHandler(assertion => exchangeBridgeAssertion(assertion, {
  appid: productionTarget.appId, workspace, apiKey:key, signingKey:process.env[environmentKey.bridgeSigningKey],
  phoneSecret:process.env[environmentKey.phoneBindingSecret],
}));
const authConfigured = [process.env[environmentKey.bridgeSigningKey], process.env[environmentKey.phoneBindingSecret]]
  .every(secret => Buffer.byteLength(secret ?? '') >= 32);
const server = warehouseServer(async () => authConfigured && await databaseReady(key), handler, bridge);
server.listen(Number(process.env.PORT ?? 9000), '0.0.0.0');
process.once('SIGTERM', () => server.close());
