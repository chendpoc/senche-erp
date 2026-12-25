import test from 'node:test';
import assert from 'node:assert/strict';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('new workbook instances retain optional pre-meeting BOM and reuse it in the final form', {skip: !process.env.PG_TEST_URL}, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('manager','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status)
        VALUES ('sample','sample','样品','N4_CONFIRM_MEETING','system-bootstrap','approved');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        SELECT 'i','sample',active_version_id,'active','{"activeNodes":["N4_CONFIRM_MEETING"],"completedNodes":[]}',true,'N4_CONFIRM_MEETING'
        FROM senche.wf_definition WHERE id='standard-sample-v21';
      INSERT INTO senche.preparation_event(sample_id,status,action,actor_id)
        VALUES('sample','preparing','select','system-bootstrap');`);
    const get = async () => (await db.query(
      "SELECT senche.stage_inbound_v1('system-bootstrap','inbound.preparation.list','{\"sampleId\":\"sample\"}') AS value"
    )).rows[0].value;
    const initial = await get();
    assert.equal(initial.canReady, true);
    assert.deepEqual(initial.definitions.map((d:{kind:string})=>d.kind), ['bom']);
    assert.equal(initial.definitions[0].formVersionId,'preparation-bom/workbook');
    const save = async (values: Record<string,unknown>, revision = 0) => db.query(
      "SELECT senche.stage_inbound_v1('system-bootstrap','inbound.preparation.save',$1)",
      [JSON.stringify({sampleId:'sample',action:'submit',kind:'bom',formVersionId:'preparation-bom/workbook', revision,values})]
    );
    await assert.rejects(save({buyer_bom_file:'foreign-file'}), /FORBIDDEN/);
    await save({buyer_bom_lines:'原料 100 克',buyer_bom_quote:12});
    const saved = await get();
    assert.equal(saved.forms[0].values.buyer_bom_lines, '原料 100 克');
    const values = (await db.query("SELECT senche.selection_form_values('i') AS value")).rows[0].value;
    assert.deepEqual(values.$standard,{buyer_bom_lines:'原料 100 克',buyer_bom_quote:12,buyer_bom_format:'text'});
    await assert.rejects(save({buyer_bom_lines:'stale'}), /CONFLICT_VERSION_MISMATCH/);
    const file = 'cloud://fixture/quote.xlsx';
    await db.query(`INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes,sample_id)
      VALUES('quote','system-bootstrap',$1,'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',50,'sample')`, [file]);
    await save({buyer_bom_file:file,buyer_bom_quote:12}, 1);
    const final = (await db.query("SELECT senche.selection_form_values('i') AS value")).rows[0].value;
    assert.deepEqual(final.$standard, {buyer_bom_file:file,buyer_bom_quote:12,buyer_bom_format:'file'});
    assert.equal((await db.query("SELECT senche.flow_attachment_visible('system-bootstrap','sample',$1) AS visible",[file])).rows[0].visible,true);
  });
});
