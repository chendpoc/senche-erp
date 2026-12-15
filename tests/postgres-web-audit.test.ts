import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('module filtering and private values are consistent across audit views', {skip: !process.env.PG_TEST_URL}, async()=>{
  await withIsolatedPg(async db=>{
    await migrate(db);
    await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_audit_log(id, actor_id, action, object_id, detail)
      VALUES ('audit-1','system-bootstrap','samples.archive','s1','{"before":{"phone":"13800001234","password":"never"},"after":{"archived":true}}'),
      ('audit-2','system-bootstrap','inbound.confirm','b1','{}')`);
    for(const op of ['audit.list','audit.export']){
      const result=await db.query("SELECT senche.stage_material_v1('65bfcd63b4754c74','system-bootstrap','web',$1,$2,null,null) AS data",[op,{module:'samples',objectId:'s1'}]);
      const rows=result.rows[0].data.rows;
      assert.equal(rows.length,1);
      assert.deepEqual(rows[0].detail,{before:{phone:'138****1234'},after:{archived:true}});
    }
  });
});
