import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { withIsolatedPg } from './helpers/postgres.ts';

test('meeting return upgrade preserves historical graphs and excludes archived and completed instances', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    const query = (sql: string, args: unknown[] = []) => transaction(pool, tx => tx.query(sql, args));
    const old = 'standard-sample-v21/1';
    const custom = 'standard-sample-v21/100';
    const active = (await query("SELECT active_version_id FROM wf_definition WHERE id='standard-sample-v21'")).rows[0].active_version_id;
    await query(`ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_publish;
      ALTER TABLE wf_definition_version DISABLE TRIGGER selection_check_forms;
      INSERT INTO wf_definition_version(id,definition_id,number,snapshot)
        SELECT 'standard-sample-v21/100',definition_id,100,jsonb_set(snapshot,'{nodes,0,layout}','{"x":70,"y":90}')
        FROM wf_definition_version WHERE id='standard-sample-v21/1';
      ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_forms;
      ALTER TABLE wf_definition_version ENABLE TRIGGER selection_check_publish;`);
    await query(`INSERT INTO biz_sample(id,code,name,owner_id,status,archived_at)
      VALUES ('active-old','A1','普通在途','system-bootstrap','N5_PRODUCT_MEETING',NULL),
        ('active-custom','A2','自定义版本在途','system-bootstrap','N4_CONFIRM_MEETING',NULL),
        ('archived','A3','归档','system-bootstrap','N5_PRODUCT_MEETING',now()),
        ('completed','A4','结束','system-bootstrap','END_ELIMINATED',NULL),
        ('legacy','A5','V1 在途','system-bootstrap','N5_PRODUCT_MEETING',NULL)`);
    await query(`INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state,current_node_key)
      SELECT id,id,CASE id WHEN 'active-custom' THEN $2 WHEN 'legacy' THEN 'standard-sample-v1/1' ELSE $1 END,
        true,CASE id WHEN 'completed' THEN 'completed' ELSE 'active' END,
        jsonb_build_object('activeNodes',jsonb_build_array(status),'completedNodes',jsonb_build_array('N3_SAMPLE_AUDIT')),status
      FROM biz_sample WHERE id IN ('active-old','active-custom','archived','completed','legacy')`, [old,custom]);
    await query(`INSERT INTO wf_sample_template_source(workflow_version_id,file_id,sheets,revision)
      VALUES ($1,'fixture-source','[{"name":"样品"}]',4),($2,'fixture-custom','[]',2)`, [old,custom]);
    await query(`INSERT INTO biz_excel_template(id,name,fields,workflow_version_id,template_code,target_node_key,mode)
      VALUES ('fixture-template','旧版模板','{}',$1,'fixture-template','N5_PRODUCT_MEETING','batch_update')`, [custom]);
    const sql = await readFile(new URL('../packages/database/src/sql/091_upgrade_meeting_return_instances.sql', import.meta.url), 'utf8');
    await query(sql);
    const rows = (await query('SELECT id,definition_version_id,version,state,current_node_key FROM wf_instance ORDER BY id')).rows;
    const byId = new Map(rows.map(row => [row.id, row]));
    const newOld = byId.get('active-old')!.definition_version_id;
    assert.notEqual(newOld, old);
    assert.equal(byId.get('active-old')!.version, 2);
    const oldCompared = (await query(`SELECT (SELECT snapshot FROM wf_definition_version WHERE id=$1)=
      (SELECT selection_meeting_return_graph(snapshot) FROM wf_definition_version WHERE id=$2) same`, [newOld,old])).rows[0];
    assert.equal(oldCompared.same, true);
    const newCustom = byId.get('active-custom')!.definition_version_id;
    assert.notEqual(newCustom, custom);
    assert.notEqual(newCustom, active);
    assert.notEqual(newCustom, newOld);
    assert.equal(byId.get('active-custom')!.current_node_key, 'N4_CONFIRM_MEETING');
    const compared = (await query(`SELECT (SELECT snapshot FROM wf_definition_version WHERE id=$1)=
      (SELECT selection_meeting_return_graph(snapshot) FROM wf_definition_version WHERE id=$2) same`, [newCustom,custom])).rows[0];
    assert.equal(compared.same, true);
    for (const id of ['archived','completed']) {
      assert.equal(byId.get(id)!.definition_version_id, old);
      assert.equal(byId.get(id)!.version, 1);
    }
    assert.equal(byId.get('legacy')!.definition_version_id, 'standard-sample-v1/1');
    assert.equal((await query("SELECT active_version_id FROM wf_definition WHERE id='standard-sample-v21'")).rows[0].active_version_id, active);
    assert.deepEqual((await query('SELECT file_id,sheets,revision FROM wf_sample_template_source WHERE workflow_version_id=$1',[newCustom])).rows[0], {file_id:'fixture-custom',sheets:[],revision:2});
    assert.deepEqual((await query("SELECT workflow_version_id,version FROM biz_excel_template WHERE id='fixture-template'")).rows[0], {workflow_version_id:newCustom,version:2});
    assert.equal((await query("SELECT count(*)::int n FROM sys_audit_log WHERE action='workflow.meetingReturnUpgrade'")).rows[0].n, 2);
    await query(sql);
    assert.deepEqual((await query('SELECT id,definition_version_id,version,state,current_node_key FROM wf_instance ORDER BY id')).rows, rows);
    await query(`INSERT INTO biz_sample(id,code,name,owner_id,status,review_status,delivery_mode,extra_data,archived_at)
      VALUES ('unbound-courier','A6','旧寄样','system-bootstrap','pending','pending','courier','{"sample_quantity":3}',NULL),
        ('unbound-onsite','A7','旧现场样品','system-bootstrap','pending','pending','onsite','{"sample_quantity":2}',NULL),
        ('unbound-archived','A8','归档未收样','system-bootstrap','pending','pending','onsite','{}',now()),
        ('unbound-approved','A9','已审核历史','system-bootstrap','stored','approved','onsite','{}',NULL)`);
    const bindSql = await readFile(new URL('../packages/database/src/sql/092_bind_unstarted_samples.sql', import.meta.url), 'utf8');
    await query(bindSql);
    const admitted = (await query(`SELECT s.id,s.status,s.review_status,s.extra_data,s.version,i.definition_version_id,i.state,t.node_id,t.assignee_role_id
      FROM biz_sample s JOIN wf_instance i ON i.sample_id=s.id JOIN wf_task t ON t.instance_id=i.id
      WHERE s.id LIKE 'unbound-%' ORDER BY s.id`)).rows;
    assert.equal(admitted.length, 2);
    for (const entry of admitted) {
      assert.equal(entry.status, 'N2_WAREHOUSE_IN');
      assert.equal(entry.review_status, 'pending');
      assert.equal(entry.version, 2);
      assert.equal(entry.definition_version_id, active);
      assert.deepEqual(entry.state, {activeNodes:['N2_WAREHOUSE_IN'],completedNodes:['N1_SUBMIT']});
      assert.equal(entry.node_id, 'N2_WAREHOUSE_IN');
      assert.equal(entry.assignee_role_id, 'warehouse_manager');
    }
    assert.deepEqual(admitted.map(row => row.extra_data.sample_quantity), [3,2]);
    await query(bindSql);
    assert.equal((await query("SELECT count(*)::int n FROM wf_instance WHERE sample_id LIKE 'unbound-%'")).rows[0].n, 2);

  });
});
