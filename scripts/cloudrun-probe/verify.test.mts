import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPool } from '../../cloudfunctions/sencheWarehouse/postgres/database.mts';

test('preview RPCs bound synthetic writes, reject public calls, roll back and serialize concurrent retries',
  {skip:!process.env.PG_TEST_URL}, async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const ctl = createPool({DATABASE_URL:url.href});
    const db = 'probe_' + randomUUID().replaceAll('-','');
    await ctl.query('CREATE DATABASE '+db);
    url.pathname = '/' + db;
    const pool = createPool({DATABASE_URL:url.href,PG_POOL_MAX:'10'});
    try {
      // Role DDL is cluster-wide; the caller provisions the preview role in its disposable instance.
      assert.equal((await pool.query("SELECT 1 FROM pg_roles WHERE rolname='service_role'")).rowCount,1,
        'Supply a disposable PG cluster with the service_role role.');
      await pool.query(await readFile(new URL('./install.sql',import.meta.url),'utf8'));
      assert.equal((await pool.query('SELECT public.senche_preview_ready_v1() AS result')).rows[0].result.ready,false);
      await pool.query(`CREATE FUNCTION public.senche_mp_auth_v1(text,text,text,text,text,text,text,text,text) RETURNS int LANGUAGE sql AS 'select 1';
        CREATE FUNCTION public.senche_mp_read_v1(text,text,text,text) RETURNS int LANGUAGE sql AS 'select 1';`);
      const publicAcl = await pool.query(`SELECT a.grantee FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE p.proname IN ('senche_preview_probe_v1','senche_preview_ready_v1') AND a.grantee=0`);
      assert.equal(publicAcl.rowCount,0);
      const request: typeof fetch = async (endpoint,init) => {
        const name = new URL(String(endpoint)).pathname.split('/').at(-1);
        const input=JSON.parse(String(init?.body));
        const client=await pool.connect();
        try {
          await client.query('BEGIN');
          await client.query('SET LOCAL ROLE service_role');
          const result=name==='senche_preview_ready_v1' ? await client.query('SELECT public.senche_preview_ready_v1() AS value') :
            await client.query('SELECT public.senche_preview_probe_v1($1,$2) AS value',[input.run_id,input.operation]);
          await client.query('COMMIT');
          return Response.json(result.rows[0].value);
        } catch(error) {
          await client.query('ROLLBACK');
          const {code,message}=error as {code:string;message:string};
          return Response.json({code,message},{status:400});
        } finally { client.release(); }
      };
      const {verify}=await import('./verify.mts');
      const report=await verify('disposable-test-key',request);
      assert.equal(report.concurrentRequests,10);
      assert.equal(report.verified,true);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM senche_preview_probe.receipt')).rows[0].n,0);
      await pool.query(await readFile(new URL('./remove.sql',import.meta.url),'utf8'));
    } finally {
      await pool.end();
      await ctl.query('DROP DATABASE '+db);
      await ctl.end();
    }
});
