import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { parseForm, validateFlowReferences } from '../packages/database/src/flow-fields.ts';

test('frozen workflow supplies X6 layout, form metadata and supplier references', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    const workspace = '65bfcd63b4754c74';
    const form = {
      fields: [
        {
          field_key: 'supplier', label: '供应商', type: 'reference', storage_target: 'extra:supplier', excel_column_key: 'supplier',
          reference: 'biz_supplier', validation: { required: true, placeholder: '请选择供应商' },
        },
      ],
    };
    const graph = {
      nodes: [
        { node_key: 'start', title: '开始', kind: 'start', stage_code: 'start', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {}, layout: { x: 40, y: 80 } },
        { node_key: 'task', title: '样品初审', kind: 'task', stage_code: 'task', assignee_policy: { kind: 'role', id: 'quality_control' }, form_version_id: 'form/1', allowed_actions: ['submit'], field_permissions: {}, layout: { x: 321, y: 87 } },
      ],
      transitions: [{ from: 'start', to: 'task' }],
    };
    await db.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier','供应商甲');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,extra_data) VALUES ('sample','S-1','样品','pending','system-bootstrap','{}');
      INSERT INTO senche.wf_form_schema(id,name,state) VALUES ('form','初审单','active');
      INSERT INTO senche.wf_definition(id,name,state) VALUES ('flow','样品流程','active');`);
    await db.query("INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot) VALUES ('form/1','form',1,$1)", [JSON.stringify(form)]);
    await db.query("INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('flow/1','flow',1,$1)", [JSON.stringify(graph)]);
    await db.query(`INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES ('instance','sample','flow/1','active','{"activeNodes":["task"],"completedNodes":["start"]}',true,'task');
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_role_id,status) VALUES ('task','instance','task','quality_control','active');
      UPDATE senche.wf_form_schema SET active_version_id='form/1' WHERE id='form';
      UPDATE senche.wf_definition SET active_version_id='flow/1' WHERE id='flow';`);
    const parsed = parseForm(form);
    assert.equal(parsed.fields[0].validation?.placeholder, '请选择供应商');
    await transaction(db, async (tx) => {
      await validateFlowReferences(tx, parsed, { supplier: 'supplier' });
      await assert.rejects(validateFlowReferences(tx, parsed, { supplier: 'missing' }), /关联记录不存在或已停用/);
    });
    const read = async () => {
      const result = await db.query('SELECT senche.stage_material_v1($1,$2,$3,$4,$5,NULL,NULL) AS data', [
        workspace, 'system-bootstrap', 'web', 'samples.detail', { id: 'sample', workspace: 'true' },
      ]);
      return result.rows[0].data;
    };
    const first = await read();
    assert.deepEqual(first.flow.nodes[1].layout, { x: 321, y: 87 });
    assert.equal(first.flow.nodes[1].formName, '初审单');
    assert.equal(first.flow.nodes[1].state, 'current');
    assert.deepEqual(first.flow.nodes[1].allowedActions, ['submit']);

    const secondGraph = structuredClone(graph);
    secondGraph.nodes[1].layout = { x: 999, y: 999 };
    await db.query("INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('flow/2','flow',2,$1)", [JSON.stringify(secondGraph)]);
    await db.query("UPDATE senche.wf_definition SET active_version_id='flow/2' WHERE id='flow'");
    const second = await read();
    assert.deepEqual(second.flow.nodes[1].layout, { x: 321, y: 87 });
  });
});
