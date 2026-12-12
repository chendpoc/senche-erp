import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { phoneNumberFields } from '../cloudfunctions/sencheWarehouse/postgres/auth.ts';
import { sharedMpAuth, supportsSharedMpAuth } from '../cloudfunctions/sencheWarehouse/postgres/shared-mp-auth.ts';
import { approvedDemoWorkspaceId } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';

test('shared WeChat RPC verifies admission, serializes refresh and never sends raw phone or tokens', {skip: !process.env.PG_TEST_URL}, async () => {
  const url = new URL(process.env.PG_TEST_URL!);
  const control = createPool({DATABASE_URL:url.href});
  const db = 'shared_auth_' + randomUUID().replaceAll('-','');
  await control.query('CREATE DATABASE ' + db);
  url.pathname = '/'+db;
  const pool = createPool({DATABASE_URL:url.href});
  const workspace = approvedDemoWorkspaceId;
  const key = 'injected-service-key';
  const phone = '13800001234';
  const secret = 'test-secret-'.repeat(4);
  const openId = 'wechat-openid-example-1234';
  const ctx = {client:'miniprogram' as const, openId, phoneSecret:secret, getPhoneNumber: async (code: string) => {
    assert.equal(code,'one-time');
    return {countryCode:86,purePhoneNumber:phone};
  }};
  const calls: Record<string,string>[] = [];
  const request: typeof fetch = async (url,options) => {
    assert.equal(url, 'https://combined-pony-d8g6eu28363d20b29.api.tcloudbasegateway.com/v1/rdb/rest/rpc/senche_mp_auth_v1');
    assert.equal(new Headers(options?.headers).get('authorization'),'Bearer '+key);
    const values = JSON.parse(String(options?.body));
    assert.ok(!String(options?.body).includes(phone) && !String(options?.body).includes(openId));
    calls.push(values);
    try {
      const reply = await pool.query('SELECT public.senche_mp_auth_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) AS payload', [
        values.workspace,values.operation,values.identity_hash,values.union_hash,values.phone_hash,
        values.masked_phone,values.previous_refresh_hash,values.access_hash,values.refresh_hash,
      ]);
      return Response.json(reply.rows[0].payload);
    } catch (cause) {
      const err = cause as {code:string;message:string};
      return Response.json({code:err.code,message:err.message},{status:400});
    }
  };
  const run = (action:string,args:unknown[]=[],id=openId) => sharedMpAuth(action,args,{...ctx,openId:id},workspace,key,request);
  try {
    await migrate(pool);
    const sql = await sharedMigration('101_mp_auth_rpc.sql');
    await pool.query(await readFile(new URL('../cloudfunctions/sencheWarehouse/postgres/sql/029_session_policy.sql', import.meta.url), 'utf8'));
    await pool.query(sql);
    await pool.query(await sharedMigration('115_workspace_authority.sql'));
    assert.ok(supportsSharedMpAuth('combined-pony-d8g6eu28363d20b29','auth.mpSession'));
    assert.ok(!supportsSharedMpAuth('other-env','auth.mpSession'));
    assert.equal((await run('auth.mpSession')).code,'TARGET');
    await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)',[workspace]);
    assert.equal((await run('auth.mpSession')).code,'PHONE_REQUIRED');
    assert.equal((await run('auth.mpBindPhone',[{code:'one-time'}])).code,'ALLOWLIST_NOT_FOUND');
    const {phoneHmac,phoneMasked} = phoneNumberFields(phone,secret);
    await pool.query('INSERT INTO senche.sys_mp_allowlist(id,phone_hmac,phone_masked) VALUES($1,$2,$3)',['allow',phoneHmac,phoneMasked]);
    await pool.query("INSERT INTO senche.sys_mp_allowlist_role(id,allowlist_id,role_id) VALUES('grant','allow','internal_buyer')");
    const bound = await run('auth.mpBindPhone',[{code:'one-time'}]);
    assert.ok(bound.ok,JSON.stringify(bound));
    assert.ok(bound.data?.permissions.length);
    assert.equal(calls.at(-1)?.access_hash,createHash('sha256').update(bound.data!.access_token).digest('hex'));
    assert.equal((await run('loginPhone',['one-time'],'other-wechat-user-example-5678')).code,'IDENTITY_CONFLICT');
    assert.equal((await run('joinStatus')).ok,true);
    const refresh = () => run('auth.refresh',[{refresh_token:bound.data!.refresh_token}]);
    const replacements = await Promise.all([refresh(),refresh()]);
    assert.equal(replacements.filter(r=>r.ok).length,1);
    assert.equal(replacements.find(r=>!r.ok)?.code,'UNAUTHORIZED');
    await pool.query('UPDATE senche.sys_mp_allowlist SET active=false');
    assert.equal((await run('auth.mpSession')).code,'ACCOUNT_DISABLED');
    const acl = await pool.query("SELECT a.grantee FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE p.oid='public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text)'::regprocedure AND a.grantee=0");
    assert.equal(acl.rowCount,0);
  } finally {
    await pool.end();
    await control.query('DROP DATABASE '+db);
    await control.end();
  }
});
