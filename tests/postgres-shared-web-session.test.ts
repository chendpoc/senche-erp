import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { sharedWebSession, supportsSharedWebSession } from '../packages/database/src/shared-web-session.ts';
import { sharedNativeAuth } from '../packages/database/src/shared-native-auth.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';
import type { AuthContext } from '../packages/database/src/auth.ts';
import { inviteNativeUser } from './helpers/native-fixture.ts';

const env = 'combined-pony-d8g6eu28363d20b29';
const appId = 'wx0d1335302a36aa18';

test('web session adapter excludes mini token issuance and mini refresh', async () => {
  assert.ok(!supportsSharedWebSession(env, 'issueWebLogin', 'miniprogram'));
  assert.ok(!supportsSharedWebSession(env, 'issueWebLogin', 'web'));
  assert.ok(!supportsSharedWebSession(env, 'auth.refresh', 'miniprogram'));
  assert.ok(!supportsSharedWebSession('other', 'webLogin', 'web'));
  assert.equal((await sharedWebSession('issueWebLogin', { client: 'miniprogram' }, workspace, 'key')).ok, false);
});

test('shared native code redemption, Web rotation, revocation and warehouse checks are transactional',
  { skip: !process.env.PG_TEST_URL }, async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'shared_web_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const request: typeof fetch = async (target, options) => {
      const name = String(target).split('/').at(-1);
      const values = JSON.parse(String(options?.body));
      try {
        const result = name === 'senche_native_auth_v1'
          ? await pool.query('SELECT public.senche_native_auth_v1($1,$2,$3,$4,$5,$6) AS data', [
              values.workspace, values.operation, values.app_id, values.identity_hash,
              values.union_hash, values.code_digest,
            ])
          : name === 'senche_web_logout_v1'
            ? await pool.query('SELECT public.senche_web_logout_v1($1,$2) AS data', [values.workspace, values.presented_hash])
            : await pool.query('SELECT public.senche_web_session_v1($1,$2,$3,$4,$5,$6) AS data', [
                values.workspace, values.operation, values.presented_hash, values.identity_hash,
                values.new_access_hash, values.new_refresh_hash,
              ]);
        return Response.json(result.rows[0].data);
      } catch (error) {
        const cause = error as { code: string; message: string };
        return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
      }
    };
    const openId = 'trusted-wechat-identity-001';
    const mini = { client: 'miniprogram' as const, appId, openId };
    const web: AuthContext = { client: 'web' };
    const run = (action: string, ctx: AuthContext, ws = workspace) =>
      sharedWebSession(action, ctx, ws, 'key', request);
    async function exchange(context = mini, ws = workspace) {
      const grant = await sharedNativeAuth('issueWebLogin', [], context, ws, 'key', request);
      assert.ok(grant.ok, JSON.stringify(grant));
      return String(grant.data.token);
    }
    try {
      await migrate(pool);
      for (const role of ['anon', 'authenticated', 'service_role']) {
        if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      }
      for (const name of [
        '102_mp_warehouse_read.sql',
        '103_web_session.sql',
        '105_mp_create.sql',
        '106_web_snapshot.sql',
        '115_workspace_authority.sql',
        '116_native_invitations.sql',
      ]) {
        await pool.query(await sharedMigration(name));
      }
      const query = "SELECT has_function_privilege($1,'public.senche_web_session_v1(text,text,text,text,text,text)','EXECUTE') AS allowed";
      for (const [role, want] of [['anon', false], ['authenticated', false], ['service_role', true]])
        assert.equal((await pool.query(query, [role])).rows[0].allowed, want);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [workspace]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      const invited = await inviteNativeUser(pool, {
        id: 'native-admin', name: 'Native Admin', openId, appId, workspace, roleIds: ['super_admin'],
      });
      assert.equal(invited.user.id, 'native-admin');
      assert.equal((await sharedNativeAuth('issueWebLogin', [], { ...mini, openId: 'mismatched-identity-99' }, workspace, 'key', request)).ok, false);
      assert.equal((await sharedNativeAuth('issueWebLogin', [], mini, 'wrong', 'key', request)).ok, false);
      const code = await exchange();
      assert.equal((await run('webLogin', { ...web, accessToken: '0'.repeat(64) })).ok, false);
      const logins = await Promise.all([0, 1].map(() => run('webLogin', { ...web, accessToken: code })));
      assert.equal(logins.filter((result) => result.ok).length, 1);
      const session = logins.find((result) => result.ok)!.data;
      const profile = await run('auth.webProfile', { ...web, accessToken: String(session.access_token) });
      assert.ok(profile.ok, JSON.stringify(profile));
      assert.equal(profile.data.user!.id, 'native-admin');
      const rotated = await Promise.all([0, 1].map(() => run('auth.refresh', { ...web, refreshToken: String(session.refresh_token) })));
      assert.equal(rotated.filter((result) => result.ok).length, 1);
      const active = rotated.find((result) => result.ok)!.data;
      assert.equal((await run('auth.webProfile', { ...web, accessToken: String(session.access_token) })).ok, false);
      await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id='native-admin'");
      assert.equal((await run('auth.webProfile', { ...web, accessToken: String(active.access_token) })).ok, false);
      assert.equal((await run('auth.refresh', { ...web, refreshToken: String(active.refresh_token) })).ok, false);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='native-admin'");
      assert.ok((await run('webLogout', { ...web, accessToken: String(active.access_token) })).ok);
      assert.equal((await run('auth.refresh', { ...web, refreshToken: String(active.refresh_token) })).ok, false);
      await pool.query("UPDATE senche.sys_user_role SET role_id='hr_reporting' WHERE user_id='native-admin'");
      assert.equal((await sharedNativeAuth('issueWebLogin', [], mini, workspace, 'key', request)).ok, false);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  });
