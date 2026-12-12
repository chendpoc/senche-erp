import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedWebSession } from '../packages/database/src/shared-web-session.ts';
import { sharedNativeAuth } from '../packages/database/src/shared-native-auth.ts';
import { sharedAuth } from '../apps/server/src/shared-auth.ts';
import type { Runtime } from '../apps/server/src/runtime.ts';

const workspace = '65bfcd63b4754c74';
const actor = {
  user: { id: 'admin', name: '管理员', dept_id: null },
  identity: null,
  access: [{ id: 'sample:list:view', name: '样品查询', role_id: 'admin', type: 'menu', parent_id: null, client_scope: 'both' }],
  expires_in: 1234,
  refresh_expires_in: 5678,
};

test('web session returns the expiry from the unified session policy', async () => {
  const result = await sharedWebSession(
    'webLogin',
    { client: 'web', accessToken: 'a'.repeat(64) },
    workspace,
    'key',
    async () => Response.json(actor),
  );
  assert.equal(result.ok, true);
  assert.equal(result.data.expires_in, 1234);
  assert.equal(result.data.refresh_expires_in, 5678);
});

test('server shared refresh returns both policy values', async () => {
  const runtime = {
    workspace,
    shared: { apiKey: 'key', request: async () => Response.json(actor) },
  } as unknown as Runtime;
  const result = await sharedAuth(runtime, 'refresh', { client: 'web', token: 'a'.repeat(64) });
  assert.equal(result.expires_in, 1234);
  assert.equal(result.refresh_expires_in, 5678);
});

test('mini program session uses native identity without access or refresh tokens', async () => {
  const result = await sharedNativeAuth(
    'auth.mpSession',
    [],
    { client: 'miniprogram', appId: 'wx0d1335302a36aa18', openId: 'trusted-wechat-identity-001' },
    workspace,
    'key',
    async () => Response.json({ ...actor, identity: 'b'.repeat(64) }),
  );
  assert.equal(result.ok, true);
  assert.equal(result.data.user.id, 'admin');
  assert.equal('access_token' in result.data, false);
  assert.equal('refresh_token' in result.data, false);
});
