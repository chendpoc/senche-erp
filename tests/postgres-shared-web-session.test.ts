import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createPool } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { sharedWebSession, supportsSharedWebSession } from '../cloudfunctions/sencheWarehouse/postgres/shared-web-session.ts';
import { approvedDemoWorkspaceId as workspace } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';
import type { AuthContext } from '../cloudfunctions/sencheWarehouse/postgres/auth.ts';

const env = 'combined-pony-d8g6eu28363d20b29';
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
test('web session adapter keeps WeChat issuance restricted to the native client', async () => {
  assert.ok(supportsSharedWebSession(env, 'issueWebLogin', 'miniprogram'));
  assert.ok(!supportsSharedWebSession(env, 'issueWebLogin', 'web'));
  assert.ok(!supportsSharedWebSession(env, 'auth.refresh', 'miniprogram'));
  assert.ok(!supportsSharedWebSession('other', 'webLogin', 'web'));
  assert.equal((await sharedWebSession('issueWebLogin', { client: 'web' }, workspace, 'key')).ok, false);
});

test('shared administrator code redemption, rotation, revocation and warehouse checks are transactional',
  { skip: !process.env.PG_TEST_URL }, async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'shared_web_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const request: typeof fetch = async (target, options) => {
      assert.equal(target, 'https://' + env + '.api.tcloudbasegateway.com/v1/rdb/rest/rpc/senche_web_session_v1');
      const v = JSON.parse(String(options?.body));
      try {
        const result = await pool.query('SELECT public.senche_web_session_v1($1,$2,$3,$4,$5,$6) AS data',
          [v.workspace,v.operation,v.presented_hash,v.identity_hash,v.new_access_hash,v.new_refresh_hash]);
        return Response.json(result.rows[0].data);
      } catch (error) {
        const e = error as { code: string; message: string };
        return Response.json({code:e.code,message:e.message},{status:400});
      }
    };
    const openId = 'trusted-wechat-identity-001';
    const mini: AuthContext = { client: 'miniprogram', openId, accessToken: 'a'.repeat(64) };
    const web: AuthContext = { client: 'web' };
    const run = (action: string, ctx: AuthContext, ws = workspace) =>
      sharedWebSession(action, ctx, ws, 'key', request);
    async function exchange() {
      const grant = await run('issueWebLogin', mini);
      assert.ok(grant.ok, JSON.stringify(grant));
      return String(grant.data.token);
    }
    try {
      await migrate(pool);
      for (const role of ['anon','authenticated','service_role']) {
        if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      }
      await pool.query(await sharedMigration('103_web_session.sql'));
      await pool.query(await readFile(new URL('../cloudfunctions/sencheWarehouse/postgres/sql/029_session_policy.sql', import.meta.url), 'utf8'));
      await pool.query(await sharedMigration('115_workspace_authority.sql'));
      const query = "SELECT has_function_privilege($1,'public.senche_web_session_v1(text,text,text,text,text,text)','EXECUTE') AS allowed";
      for (const [role,want] of [['anon',false],['authenticated',false],['service_role',true]])
        assert.equal((await pool.query(query,[role])).rows[0].allowed,want);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)',[workspace]);
      const identity = digest(openId);
      await pool.query(`UPDATE senche.sys_user SET status='active', phone_hmac=repeat('f',64),
        service_fields=jsonb_build_object('proof',jsonb_build_object('verified',true,'identity',$1::text)) WHERE id='system-bootstrap'`,[identity]);
      await pool.query(`INSERT INTO senche.sys_mp_allowlist(id,phone_hmac,phone_masked,bound_user_id)
        VALUES('admission',repeat('f',64),'138****1234','system-bootstrap')`);
      await pool.query(`INSERT INTO senche.sys_user_identity(id,user_id,provider,openid)
        VALUES('wx','system-bootstrap','wechat_openid_sha256',$1)`,[identity]);
      await pool.query(`INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version,identity_digest)
        SELECT 'native',id,$1,$2,now()+interval '1 hour',now()+interval '1 day','miniprogram',token_version,$3
        FROM senche.sys_user WHERE id='system-bootstrap'`,[digest(mini.accessToken!),digest('refresh'),identity]);
      assert.equal((await run('issueWebLogin',{...mini,openId:'mismatched-identity-99'})).ok,false);
      assert.equal((await run('issueWebLogin',mini,'wrong')).ok,false);
      const stale = await exchange();
      const code = await exchange();
      assert.equal((await run('webLogin',{...web,accessToken:stale})).ok,false);
      const logins = await Promise.all([0,1].map(()=>run('webLogin',{...web,accessToken:code})));
      assert.equal(logins.filter(r=>r.ok).length,1);
      const session = logins.find(r=>r.ok)!.data;
      const profile = await run('auth.webProfile',{...web,accessToken:String(session.access_token)});
      assert.ok(profile.ok,JSON.stringify(profile));
      assert.equal(profile.data.user!.id,'system-bootstrap');
      const rotated = await Promise.all([0,1].map(()=>run('auth.refresh',{...web,refreshToken:String(session.refresh_token)})));
      assert.equal(rotated.filter(r=>r.ok).length,1);
      const active = rotated.find(r=>r.ok)!.data;
      assert.equal((await run('auth.webProfile',{...web,accessToken:String(session.access_token)})).ok,false);
      await pool.query("UPDATE senche.sys_mp_allowlist SET active=false WHERE id='admission'");
      assert.equal((await run('auth.webProfile',{...web,accessToken:String(active.access_token)})).ok,false);
      assert.equal((await run('auth.refresh',{...web,refreshToken:String(active.refresh_token)})).ok,false);
      await pool.query("UPDATE senche.sys_mp_allowlist SET active=true WHERE id='admission'");
      assert.ok((await run('webLogout',{...web,accessToken:String(active.access_token)})).ok);
      assert.equal((await run('auth.refresh',{...web,refreshToken:String(active.refresh_token)})).ok,false);
      await pool.query("UPDATE senche.sys_user_role SET role_id='internal_buyer' WHERE user_id='system-bootstrap'");
      assert.equal((await run('issueWebLogin',mini)).ok,false);
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  });
