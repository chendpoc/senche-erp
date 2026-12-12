import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { sharedMigration } from './helpers/shared-migration.ts';
import test from 'node:test';
import { createPool } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { sharedWebAllowlist } from '../cloudfunctions/sencheWarehouse/postgres/shared-web-allowlist.ts';
import { approvedDemoWorkspaceId } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';

test('shared web allowlist grants bounded roles, lists masked phones, revokes sessions atomically and prevents stale updates',
  { skip: !process.env.PG_TEST_URL }, async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const ctl = createPool({ DATABASE_URL: url.href });
    const db = 'allowlist_' + randomUUID().replaceAll('-', '');
    await ctl.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const token = 'a'.repeat(64);
    const identity = 'b'.repeat(64);
    const phone = '13800001234';
    const phoneSecret = 'disposable-allowlist-'.repeat(2);
    let workspace = approvedDemoWorkspaceId;
    const request: typeof fetch = async (endpoint, options) => {
      assert.ok(String(endpoint).endsWith('/rpc/senche_web_allowlist_v1'));
      const body = String(options?.body);
      assert.ok(!body.includes(phone) && !body.includes(token));
      const p = JSON.parse(body);
      try {
        const { rows } = await pool.query('SELECT public.senche_web_allowlist_v1($1,$2,$3,$4) AS value',
          [p.workspace,p.access_hash,p.operation,p.input]);
        return Response.json(rows[0].value);
      } catch (error) {
        const { code, message } = error as {code:string;message:string};
        return Response.json({code,message},{status:400});
      }
    };
    const call = (op: string, ...args: unknown[]) =>
      sharedWebAllowlist('allowlist.' + op, args, {client:'web', accessToken: token, phoneSecret}, workspace, 'key', request);
    try {
      await migrate(pool);
      for (const name of ['103_web_session.sql','104_web_allowlist.sql']) {
        await pool.query(await sharedMigration(name));
      }
      await pool.query(await sharedMigration('115_workspace_authority.sql'));
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)',[workspace]);
      await pool.query("INSERT INTO senche.sys_user(id,name,status,phone_hmac,service_fields) VALUES ('actor','仓储主管','active',repeat('f',64),$1)",
        [{proof:{verified:true,identity}}]);
      await pool.query("INSERT INTO senche.sys_mp_allowlist(id,phone_hmac,phone_masked,bound_user_id) VALUES ('admin-phone',repeat('f',64),'139****0000','actor')");
      await pool.query("INSERT INTO senche.sys_user_identity(id,user_id,provider,openid) VALUES ('wx','actor','wechat_openid_sha256',$1)",[identity]);
      await pool.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('admin-role','actor','warehouse_manager')");
      await pool.query("INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,identity_digest,expires_at,client_scope) VALUES ('token','actor',$1,$2,now()+interval '1 day','web')",
        [createHash('sha256').update(token).digest('hex'),identity]);
      const options = await call('options');
      assert.ok(options.ok,JSON.stringify(options));
      const data = options.data as {roles:{id:string}[]};
      assert.ok(data.roles.some(r=>r.id==='internal_buyer'));
      assert.ok(data.roles.some(r=>r.id==='external_buyer' && (r as {name?:string}).name==='外部买手'));
      assert.deepEqual((await pool.query("SELECT id,data_scope FROM senche.sys_role WHERE id IN ('external_buyer','internal_buyer') ORDER BY id")).rows,
        [{id:'external_buyer',data_scope:'SELF'},{id:'internal_buyer',data_scope:'SELF'}]);
      assert.deepEqual((await pool.query("SELECT menu_id FROM senche.sys_role_menu WHERE role_id='external_buyer' ORDER BY menu_id")).rows.map(i=>i.menu_id),
        ['inbound:claim','sample:list:view','sample:record:create','sample:record:supplement','warehouse']);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM senche.sys_user_role WHERE role_id='external_buyer'")).rows[0].n,0);
      assert.ok(data.roles.some(r=>r.id==='warehouse_sample_reader'));
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM senche.sys_user_role WHERE role_id='warehouse_sample_reader'")).rows[0].n,0);
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM senche.sys_mp_allowlist_role WHERE role_id='warehouse_sample_reader'")).rows[0].n,0);
      assert.ok(!data.roles.some(r=>r.id==='super_admin'));
      const input = { phone, name:'小林', dept_id:'root', preset_role_ids:['internal_buyer'] };
      assert.equal((await call('create',{...input,preset_role_ids:['super_admin']})).code,'FORBIDDEN');
      const created = await call('create',input);
      assert.ok(created.ok,JSON.stringify(created));
      const row = created.data as {id:string;version:number};
      assert.equal((await call('create',input)).code,'ALREADY_EXISTS');
      const found = await call('list',{search:phone,active:true,page:1,pageSize:1});
      assert.ok(found.ok);
      const page = found.data as {rows:Record<string,unknown>[];hasMore:boolean};
      assert.equal(page.hasMore,false);
      assert.equal(page.rows[0].phone_masked,'138****1234');
      assert.equal(page.rows[0].phone_hmac,undefined);
      assert.deepEqual(page.rows[0].preset_role_ids,['internal_buyer']);
      await pool.query("INSERT INTO senche.sys_user (id,name,status) VALUES('buyer','买手','active')");
      await pool.query("UPDATE senche.sys_mp_allowlist SET bound_user_id='buyer' WHERE id=$1",[row.id]);
      await pool.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('buyer-role','buyer','internal_buyer')");
      await pool.query("INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,expires_at,client_scope) VALUES('buyer-token','buyer','buyer-test-token',now()+interval '1 day','miniprogram')");
      assert.equal((await call('revoke',{...row,version:row.version+1})).code,'CONFLICT_VERSION_MISMATCH');
      assert.ok((await call('revoke',row)).ok);
      assert.equal((await call('revoke',row)).code,'CONFLICT_VERSION_MISMATCH');
      assert.equal((await pool.query("SELECT token_version FROM senche.sys_user WHERE id='buyer'")).rows[0].token_version,2);
      assert.ok((await pool.query("SELECT revoked_at FROM senche.sys_user_access_token WHERE id='buyer-token'")).rows[0].revoked_at);
      assert.deepEqual((await pool.query("SELECT action FROM senche.sys_audit_log WHERE object_id=$1 ORDER BY action",[row.id])).rows,
        [{action:'allowlist.create'},{action:'allowlist.revoke'}]);
      const report = await call('batchImport', {dept_id:'root', preset_role_ids:['internal_buyer'], format:'csv',
        content:'phone,name\n'+phone+',重复\n13700001235,买手\ninvalid,错误'});
      assert.deepEqual(report, {ok:true,data:{added:1,duplicates:1,errors:[{row:4,message:'手机号或姓名格式无效'}]}});
      assert.equal((await call('batchImport',{dept_id:'root',preset_role_ids:['super_admin'],format:'csv',content:'phone\n13700001236'})).code,'FORBIDDEN');
      const excel = createRequire(import.meta.url)('../tools/node_modules/exceljs');
      const workbook = new excel.Workbook();
      workbook.addWorksheet('准入名单').addRows([['手机号','姓名'],[13700001235,'重复'],['13600001234','新买手']]);
      const excelReport = await call('batchImport',{dept_id:'root',preset_role_ids:['internal_buyer'],format:'xlsx',
        content:Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64')});
      assert.deepEqual(excelReport,{ok:true,data:{added:1,duplicates:1,errors:[]}});
      const after = {id:row.id,version:row.version+1};
      assert.equal((await call('update',{...after,active:true,preset_role_ids:['super_admin']})).code,'FORBIDDEN');
      assert.equal((await call('update',{...after,valid_from:'2030-01-01T00:00:00Z',expires_at:'2029-01-01T00:00:00Z'})).code,'INVALID_ARGUMENT');
      const synced = await call('update',{...after,active:true,sync_user:true,preset_role_ids:['external_buyer']});
      assert.ok(synced.ok, JSON.stringify(synced));
      assert.deepEqual((await pool.query("SELECT role_id FROM senche.sys_user_role WHERE user_id='buyer' AND deleted_at IS NULL")).rows,[{role_id:'external_buyer'}]);
      await pool.query("INSERT INTO senche.sys_user_identity(id,user_id,provider,openid) VALUES('old-buyer','buyer','wechat_openid_sha256',repeat('d',64))");
      const unbind = await call('unbindWechat',{id:row.id,version:after.version+1});
      assert.ok(unbind.ok,JSON.stringify(unbind));
      assert.deepEqual((await pool.query('SELECT bound_user_id,reserved_user_id FROM senche.sys_mp_allowlist WHERE id=$1',[row.id])).rows,
        [{bound_user_id:null,reserved_user_id:'buyer'}]);
      assert.ok((await pool.query("SELECT deleted_at FROM senche.sys_user_identity WHERE id='old-buyer'")).rows[0].deleted_at);
      const key = {id:row.id,version:after.version+2};
      assert.equal((await call('rebindPhone',{...key,phone:'13700001235'})).code,'ALREADY_EXISTS');
      const rebind = await call('rebindPhone',{...key,phone:'13600001236'});
      assert.ok(rebind.ok,JSON.stringify(rebind));
      assert.equal((await pool.query("SELECT phone_masked FROM senche.sys_user WHERE id='buyer'")).rows[0].phone_masked,'136****1236');
      workspace='wrong';
      assert.equal((await call('list')).code,'TARGET');
    } finally {
      await pool.end();
      await ctl.query('DROP DATABASE '+db);
      await ctl.end();
    }
});
