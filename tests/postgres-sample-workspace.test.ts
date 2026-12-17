import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('sample workspace filters, flow, timeline and blind projection share server authorization', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    const workspace = '65bfcd63b4754c74';
    const graph = JSON.stringify({
      nodes: [
        { node_key: 'N1', title: '买手提报', kind: 'start' },
        { node_key: 'N2', title: '品控审核', kind: 'approval' },
        { node_key: 'N3', title: '完成', kind: 'end' },
      ],
      transitions: [
        { from: 'N1', to: 'N2' },
        { from: 'N2', to: 'N3' },
      ],
    });
    await db.query("SELECT set_config('senche.client_scope','web',false),set_config('search_path','senche,public',false)");
    await db.query(
      `INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
       UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
       INSERT INTO senche.sys_user(id,name,status,dept_id) VALUES
         ('buyer','买手甲','active','root'),('outsider','买手乙','active','root'),('reviewer','品控丙','active','root');
       INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
         ('buyer-role','buyer','external_buyer'),('outsider-role','outsider','external_buyer'),
         ('reviewer-quality','reviewer','quality_control'),('reviewer-reader','reviewer','warehouse_sample_reader');
       INSERT INTO senche.biz_category(id,name,code_prefix) VALUES ('cat','杯壶','CUP'),('other','其他','OTH');
       INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier','供应商甲');
       INSERT INTO senche.biz_shelf(id,code,name,warehouse_id) VALUES ('shelf','A-01','A 区 01','${workspace}');
       INSERT INTO senche.biz_sample(id,code,product_code,name,status,owner_id,category_id,supplier_id,supplier,delivery_mode,extra_data,updated_at)
         VALUES ('sample-one','S-1','P-ALPHA','蓝色保温杯','pending','buyer','cat','supplier','供应商甲','courier',
           '{"submitterId":"buyer","sample_quantity":4}','2026-01-15T08:00:00Z'),
           ('sample-two','S-2','P-BETA','收纳箱','stored','system-bootstrap','other','supplier','供应商甲','onsite','{}','2026-01-10T08:00:00Z');
       INSERT INTO senche.biz_receipt_batch(id,sample_id,quantity,state,received_by,received_at,confirmed_by,confirmed_at,original_shelf_id)
         VALUES ('batch-one','sample-one',2,'confirmed','system-bootstrap','2026-01-14T08:00:00Z','system-bootstrap','2026-01-15T08:00:00Z','shelf');
       INSERT INTO senche.biz_sample_attachment(id,sample_id,file_id,metadata) VALUES
         ('attachment-one','sample-one','cloud://fixture/sample.jpg','{"kind":"product"}');
       INSERT INTO senche.sys_audit_log(id,actor_id,action,object_id,detail,created_at) VALUES
         ('audit-one','buyer','samples.create','sample-one','{"fields":["name"]}','2026-01-12T08:00:00Z');
       INSERT INTO senche.wf_definition(id,name,state) VALUES ('flow','样品流程','active');
       INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('flow/1','flow',1,'${graph}');
       INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key) VALUES
         ('instance-one','sample-one','flow/1','active','{"activeNodes":["N2"],"completedNodes":["N1"]}',true,'N2');
       INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_role_id,status) VALUES
         ('task-one','instance-one','N1',NULL,'completed'),('task-two','instance-one','N2','quality_control','active');
       INSERT INTO senche.wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,comment,sample_version,created_at) VALUES
         ('submission-one','task-one',NULL,'buyer','{}','[{"field_key":"name","old_value":null,"new_value":"蓝色保温杯"}]',
           'submit','请核对买手联系方式',1,'2026-01-16T08:00:00Z');`);
    async function read(actor: string, operation: string, input: Record<string, unknown>) {
      const result = await db.query(
        'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,NULL,NULL) AS data',
        [workspace, actor, 'web', operation, input],
      );
      return result.rows[0].data;
    }

    const filtered = await read('system-bootstrap', 'samples.list', {
      keyword: 'alpha',
      status: 'pending',
      categoryId: 'cat',
      ownerId: 'buyer',
      from: '2026-01-15',
      to: '2026-01-15',
      page: 1,
      pageSize: 50,
    });
    assert.equal(filtered.rows.length, 1);
    assert.equal(filtered.rows[0].id, 'sample-one');
    assert.equal(filtered.rows[0].categoryName, '杯壶');
    assert.equal(filtered.rows[0].receivedQuantity, 2);
    assert.equal(filtered.rows[0].expectedQuantity, 4);
    assert.equal(filtered.rows[0].ownerName, '买手甲');
    assert.equal((await read('system-bootstrap', 'samples.list', { from: '2026-01-16' })).rows.length, 0);
    assert.equal((await read('outsider', 'samples.list', {})).rows.length, 0);
    assert.equal((await read('buyer', 'samples.list', {})).rows.length, 1);
    await assert.rejects(read('reviewer', 'samples.list', { ownerId: 'buyer' }), /FORBIDDEN/);

    await db.query("UPDATE senche.biz_sample SET owner_id='system-bootstrap' WHERE id='sample-one'");
    const bySubmitter = await read('system-bootstrap', 'samples.list', { submitterId: 'buyer' });
    assert.deepEqual(bySubmitter.rows.map((row: { id: string }) => row.id), ['sample-one']);
    assert.equal((await read('system-bootstrap', 'samples.list', { submitterId: 'system-bootstrap' })).rows.length, 0);
    await assert.rejects(read('reviewer', 'samples.list', { submitterId: 'buyer' }), /FORBIDDEN/);
    await db.query("UPDATE senche.biz_sample SET owner_id='buyer' WHERE id='sample-one'");

    const workspaceData = await read('system-bootstrap', 'samples.detail', {
      id: 'sample-one',
      workspace: 'true',
    });
    assert.deepEqual(
      workspaceData.flow.nodes.map((node: { state: string }) => node.state),
      ['completed', 'current', 'pending'],
    );
    assert.equal(workspaceData.batches[0].quantity, 2);
    assert.equal(workspaceData.attachments[0].fileId, 'cloud://fixture/sample.jpg');
    assert.deepEqual(
      workspaceData.timeline.map((event: { id: string }) => event.id),
      ['flow:submission-one', 'audit:audit-one'],
    );
    assert.equal(workspaceData.timeline[0].actorName, '买手甲');

    const blind = await read('reviewer', 'samples.detail', { id: 'sample-one', workspace: 'true' });
    assert.equal(blind.blind, true);
    assert.equal(blind.sample.ownerName, undefined);
    assert.equal(blind.sample.ownerId, undefined);
    assert.equal(blind.sample.material, undefined);
    assert.deepEqual(blind.attachments, []);
    assert.equal(blind.batches[0].receivedByName, null);
    assert.equal(blind.timeline[0].actorId, null);
    assert.equal(blind.timeline[0].actorName, '盲审处理');
    assert.equal(blind.timeline[0].comment, null);
    assert.deepEqual(blind.timeline[0].detail, {});
    await assert.rejects(read('outsider', 'samples.detail', { id: 'sample-one', workspace: 'true' }), /NOT_FOUND/);

    const legacy = await read('system-bootstrap', 'samples.detail', { id: 'sample-one' });
    assert.equal(legacy.id, 'sample-one');
    assert.equal(legacy.flow, undefined);
  });
});
