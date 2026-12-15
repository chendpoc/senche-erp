import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('supplier review is versioned and disabled suppliers stay in history', {skip: !process.env.PG_TEST_URL}, async()=>{
  await withIsolatedPg(async db=>{
    await migrate(db);
    await db.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
    const run = async (op:string, body:object) => (await db.query(
      "SELECT senche.stage_material_v1('65bfcd63b4754c74','system-bootstrap','web',$1,$2,CASE WHEN $1 IN ('master.suppliers.get','master.suppliers.list','master.suppliers.lookup') THEN NULL ELSE gen_random_uuid()::text END,repeat('a',64)) AS data",
      ['master.suppliers.'+op,body])).rows[0].data;
    const {id,version}=await run('create',{name:'工厂',organizationCode:'A12345678',capacity:'1000',endorsement:'证书'});
    await assert.rejects(run('review',{id,version,conclusion:'risky'}),/INVALID_ARGUMENT/);
    await run('review',{id,version,conclusion:'risky',note:'需复核'});
    await assert.rejects(run('review',{id,version,conclusion:'approved'}),/CONFLICT_VERSION_MISMATCH/);
    const info=await run('get',{id});
    assert.equal(info.reviews.length,1);
    assert.equal(info.capacity,'1000');
    assert.equal((await run('list',{creditCode:'A123',riskStatus:'risky'})).rows[0].id,id);
    await run('update',{id,version:info.version,enabled:false});
    assert.equal((await run('get',{id})).enabled,false);
    assert.ok(!(await run('lookup',{})).rows.some((row:{id:string})=>row.id===id));
  });
});
