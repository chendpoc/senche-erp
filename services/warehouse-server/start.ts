import { createBridgeHandler } from './bridge-http.mts';
import { exchangeBridgeAssertion } from './postgres/bridge.mts';
import { adminHttp } from './assets/http.js';
import { fileURLToPath } from 'node:url';
import { createAdminHandler } from './admin.mts';
import { databaseReady, warehouseServer } from './server.mts';

import { sharedWebSession, supportsSharedWebSession } from './postgres/shared-web-session.mts';
import { sharedWebAllowlist, supportsSharedWebAllowlist } from './postgres/shared-web-allowlist.mts';
import { sharedWebSnapshot } from './postgres/shared-web-snapshot.mts';
import { targetEnvironment } from './postgres/shared-rpc.mts';

const workspace = '65bfcd63b4754c74';
const key = process.env.CLOUDBASE_API_KEY;
const base = process.env.SENCHE_ADMIN_URL ?? 'https://admin-next.senche.space/mini';
if (!['https://admin-next.senche.space/mini', 'https://senche.space/mini'].includes(base))
  throw new Error('Unexpected warehouse admin URL');
const handler = createAdminHandler({
  adminHttp, base,
  directory: fileURLToPath(new URL('./assets/', import.meta.url)),
  async invoke(command, web) {
    const credentials = { client: 'web' as const, accessToken: web.credential, refreshToken: web.refreshCredential,
      phoneSecret: process.env.SENCHE_PHONE_BINDING_SECRET };
    if (supportsSharedWebSession(targetEnvironment, command.action, 'web'))
      return sharedWebSession(command.action, credentials, workspace, key);
    if (command.action === 'getSnapshot') return sharedWebSnapshot(command.args, credentials, workspace, key);
    if (supportsSharedWebAllowlist(targetEnvironment, command.action))
      return sharedWebAllowlist(command.action, command.args, credentials, workspace, key);
    return { ok: false, status: 501, code: 'PREVIEW_ACTION_UNAVAILABLE', message: '当前预览尚未开放此操作' };
  },
});
const bridge = createBridgeHandler(assertion => exchangeBridgeAssertion(assertion, {
  appid:'wx0d1335302a36aa18', workspace, apiKey:key, signingKey:process.env.WX_BRIDGE_SIGNING_KEY,
  phoneSecret:process.env.SENCHE_PHONE_BINDING_SECRET,
}));
const authConfigured = [process.env.WX_BRIDGE_SIGNING_KEY, process.env.SENCHE_PHONE_BINDING_SECRET]
  .every(secret => Buffer.byteLength(secret ?? '') >= 32);
const server = warehouseServer(async () => authConfigured && await databaseReady(key), handler, bridge);
server.listen(Number(process.env.PORT ?? 9000), '0.0.0.0');
process.once('SIGTERM', () => server.close());
