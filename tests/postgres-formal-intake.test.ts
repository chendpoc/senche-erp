import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('formal intake requires all four fields and creates no inventory', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async db => {
    await migrate(db);
    await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.biz_category(id,name,code_prefix) VALUES ('cup','杯','CUP');
      INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes)
        VALUES ('pic','system-bootstrap','fixture.jpg','image/jpeg',40);`);
    const input = { name:'水杯', categoryId:'cup', deliveryMode:'onsite',
      material:{ notes:'350ml', productImages:['fixture.jpg'] } };
    const create = (body: object) => db.query("SELECT senche.stage_samples_v1('system-bootstrap','samples.create',$1) AS result", [body]);
    for (const missing of [{...input,name:''},{...input,categoryId:null},
      {...input,material:{...input.material,notes:' '}},{...input,material:{...input.material,productImages:[]}}]) {
      await assert.rejects(create(missing), /INVALID_ARGUMENT/);
    }
    const {id} = (await create(input)).rows[0].result;
    const saved = await db.query('SELECT owner_id,supplier_id FROM senche.biz_sample WHERE id=$1',[id]);
    assert.deepEqual(saved.rows,[{owner_id:'system-bootstrap',supplier_id:null}]);
    assert.equal((await db.query('SELECT 1 FROM senche.biz_sample_unit WHERE sample_id=$1',[id])).rowCount,0);
  });
});
