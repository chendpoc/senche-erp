import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { provisionGatewayAdmin } from '../packages/database/src/gateway.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { invitationAdmin, nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { sharedNativeAuth, sharedInvitationAdmin } from '../packages/database/src/shared-native-auth.ts';
import { phoneNumberFields } from '../packages/database/src/auth.ts';
import { sharedCreate } from '../packages/database/src/shared-create.ts';
import { sharedWebSession } from '../packages/database/src/shared-web-session.ts';
import { sharedWebSnapshot } from '../packages/database/src/shared-web-snapshot.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';

const { createHandler, APP_ID, WORKSPACE_ID } = createRequire(import.meta.url)('../cloudfunctions/sencheWarehouse/handler.js');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const rpc = {
  senche_native_auth_v1: ['workspace', 'operation', 'app_id', 'identity_hash', 'union_hash', 'code_digest'],
  senche_invitation_admin_v1: ['workspace', 'access_hash', 'operation', 'input'],
  senche_web_session_v1: ['workspace', 'operation', 'presented_hash', 'identity_hash', 'new_access_hash', 'new_refresh_hash'],
  senche_mp_create_v1: ['workspace', 'identity_hash', 'access_hash', 'request_id', 'operation', 'definition_id', 'expected', 'change'],
  senche_web_snapshot_v1: ['workspace', 'access_hash'],
  senche_web_logout_v1: ['workspace', 'presented_hash'],
} as const;

test('admin invitation → native buyer bind → sample creation → web snapshot → immediate revocation', { skip: !process.env.PG_TEST_URL }, async () => {
  const url = new URL(process.env.PG_TEST_URL!);
  const db = 'client_loop_' + randomUUID().replaceAll('-', '');
  const ctl = createPool({ DATABASE_URL: url.href });
  await ctl.query('CREATE DATABASE ' + db);
  url.pathname = '/' + db;
  const pool = createPool({ DATABASE_URL: url.href });
  const config = { workspace, appid: APP_ID, apiKey: 'fixture-service-key', phoneSecret: randomBytes(32).toString('hex') };
  const request: typeof fetch = async (url, options) => {
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer ' + config.apiKey);
    const name = String(url).split('/').at(-1) as keyof typeof rpc;
    assert.ok(Object.hasOwn(rpc, name));
    const params = JSON.parse(String(options?.body));
    assert.deepEqual(Object.keys(params).sort(), [...rpc[name]].sort());
    const keys: readonly string[] = rpc[name];
    const connection = await pool.connect();
    try {
      await connection.query('BEGIN');
      await connection.query('SET LOCAL ROLE service_role');
      const placeholders = keys.map((_, index) => '$' + (index + 1)).join(',');
      const result = await connection.query('SELECT public.' + name + '(' + placeholders + ') AS result', keys.map(key => params[key]));
      await connection.query('COMMIT');
      return Response.json(result.rows[0].result);
    } catch (error) {
      await connection.query('ROLLBACK');
      const cause = error as { code: string; message: string };
      if (cause.code !== 'P0001') throw error;
      return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
    } finally {
      connection.release();
    }
  };
  try {
    await migrate(pool);
    for (const role of ['anon', 'authenticated', 'service_role'])
      if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
        await pool.query('CREATE ROLE ' + role);
    for (const name of ['101_mp_auth_rpc', '102_mp_warehouse_read', '103_web_session', '105_mp_create', '106_web_snapshot'])
      await pool.query(await sharedMigration(name));
    await pool.query(await sharedMigration('115_workspace_authority.sql'));
    await pool.query(await sharedMigration('116_native_invitations.sql'));

    const admin = 'trusted-cross-client-admin';
    const buyer = 'trusted-cross-client-buyer';
    const { phoneHmac, phoneMasked } = phoneNumberFields('13800000001', config.phoneSecret);
    await provisionGatewayAdmin(pool, { identityDigest: hash(admin), phoneHmac, maskedPhone: phoneMasked }, workspace);
    const adminInvite = await transaction(pool, async tx => {
      await tx.query("INSERT INTO sys_user(id,name,dept_id,status) VALUES('web-admin','Web Admin','root','active'),('buyer-user','Buyer','root','active')");
      await tx.query("INSERT INTO sys_user_role(id,user_id,role_id) VALUES('web-admin-role','web-admin','super_admin'),('buyer-role','buyer-user','external_buyer')");
      return invitationAdmin(tx, { userId: 'system-bootstrap', clientScope: 'web' }, 'create', { user_id: 'web-admin' }, workspace);
    });
    const adminNative = await sharedNativeAuth('auth.inviteRedeem', [adminInvite.code], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(adminNative.ok, adminNative.code);
    const webCode = await sharedNativeAuth('issueWebLogin', [], { client: 'miniprogram', appId: APP_ID, openId: admin }, workspace, config.apiKey, request);
    assert.ok(webCode.ok, webCode.code);
    const webLogin = await sharedWebSession('webLogin', { client: 'web', accessToken: webCode.data!.token }, workspace, config.apiKey, request);
    assert.ok(webLogin.ok, webLogin.code);
    const web = { client: 'web' as const, accessToken: webLogin.data!.access_token, phoneSecret: config.phoneSecret };

    const invite = await sharedInvitationAdmin('create', { user_id: 'buyer-user' }, web.accessToken, workspace, config.apiKey, request);
    assert.ok(invite.ok, invite.code);
    const login = await sharedNativeAuth('auth.inviteRedeem', [invite.data!.code], { client: 'miniprogram', appId: APP_ID, openId: buyer }, workspace, config.apiKey, request);
    assert.ok(login.ok, login.code);
    const scope = { id: WORKSPACE_ID, memberId: login.data!.user.id, accountId: nativeIdentityDigest(APP_ID, buyer) };
    const fields = {
      name: '跨端验收杯', category: ['家居生活', '杯壶器皿'], spec: '350 mL', quantity: 2,
      supplier: '厂家', carrier: '顺丰速运', trackingNo: 'MP-WEB-001', images: [],
    };
    const handler = createHandler({
      read: assert.fail,
      commit: assert.fail,
      warehousePayloadLimit: Infinity,
      env: { SENCHE_WAREHOUSE_SIGNING_KEY: randomBytes(32).toString('hex') },
    });
    const save = (requestId: string) => {
      const event = { action: 'saveSample', args: [fields, '', requestId, { intent: 'createNew', scope }] };
      return sharedCreate(event, { client: 'miniprogram', appId: APP_ID, openId: buyer }, workspace, config.apiKey,
        (read, commit) => handler(event, { APPID: APP_ID, OPENID: buyer, ENV: 'fixture' }, undefined, undefined, { read, commit }), request);
    };
    const requestId = 'cross-client-create-001';
    const created = await save(requestId);
    assert.ok(created.ok, created.code);
    const snapshot = await sharedWebSnapshot([], web, workspace, config.apiKey, request);
    assert.ok(snapshot.ok, snapshot.code);
    assert.ok(snapshot.data.samples.some((sample: { id: string; name: string }) => sample.id === created.data.id && sample.name === fields.name));
    const logout = await sharedWebSession('webLogout', web, workspace, config.apiKey, request);
    assert.ok(logout.ok, logout.code);
    assert.equal((await sharedWebSnapshot([], web, workspace, config.apiKey, request)).code, 'UNAUTHORIZED');

    const current = await pool.query("SELECT version FROM senche.sys_user WHERE id='buyer-user'");
    const unbound = await sharedInvitationAdmin('unbind', { user_id: 'buyer-user', version: current.rows[0].version }, webLogin.data!.access_token, workspace, config.apiKey, request);
    assert.equal(unbound.code, 'SESSION_REVOKED');
    const facts = async () => (await pool.query(`SELECT
      (SELECT jsonb_agg(to_jsonb(s) ORDER BY id) FROM senche.biz_sample s) samples,
      (SELECT jsonb_agg(to_jsonb(i) ORDER BY id) FROM senche.wf_instance i) instances,
      (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM senche.wf_task t) tasks,
      (SELECT jsonb_agg(to_jsonb(f) ORDER BY path,entry) FROM senche.gateway_warehouse_fragment f) fragments,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM senche.sys_audit_log l) audit`)).rows[0];
    await transaction(pool, tx => invitationAdmin(tx, { userId: 'system-bootstrap', clientScope: 'web' }, 'unbind', { user_id: 'buyer-user', version: current.rows[0].version }, workspace));
    const before = await facts();
    assert.equal(before.samples.length, 1);
    assert.equal(before.instances.length, 1);
    assert.equal(before.tasks.length, 1);
    for (const id of [requestId, 'cross-client-create-002']) {
      const denied = await save(id);
      assert.equal(denied.status, 401);
      assert.equal(denied.code, 'INVITE_REQUIRED');
    }
    assert.deepEqual(await facts(), before);
  } finally {
    await pool.end();
    await ctl.query('DROP DATABASE ' + db);
    await ctl.end();
  }
});
