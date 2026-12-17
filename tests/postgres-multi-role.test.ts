import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { executeFlowAction, startFlowInstance } from '../packages/database/src/flow-runtime.ts';

test('multiple assigned roles receive tasks and only one submission advances the node', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (db) => {
    await migrate(db);
    const workspace = '65bfcd63b4754c74';
    const graph = {
      nodes: [
        { node_key: 'start', title: '开始', kind: 'start', stage_code: 'start', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
        { node_key: 'review', title: '审核', kind: 'approval', stage_code: 'review', assignee_policy: { kind: 'role', id: 'quality_control', routes: { quality_control: 'quality_control', pricing_food: 'pricing_food' } }, form_version_id: 'form/1', allowed_actions: ['approve'], field_permissions: {} },
        { node_key: 'end', title: '结束', kind: 'end', stage_code: 'end', assignee_policy: { kind: 'owner' }, allowed_actions: [], field_permissions: {} },
      ],
      transitions: [{ from: 'start', to: 'review' }, { from: 'review', to: 'end' }],
    };
    await db.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
      UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user(id,name,status) VALUES ('quality','品控','active'),('pricing','核价','active');
      INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('workflow_action_all','流程办理','ALL');
      INSERT INTO senche.sys_role_menu(id,role_id,menu_id) VALUES
        ('workflow_action_all/approve','workflow_action_all','workflow:node:approve');
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
        ('quality-task','quality','quality_control'),('quality-reader','quality','warehouse_sample_reader'),
        ('quality-action','quality','workflow_action_all'),
        ('pricing-task','pricing','pricing_food'),('pricing-reader','pricing','warehouse_sample_reader'),
        ('pricing-action','pricing','workflow_action_all');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,extra_data) VALUES ('sample','S-1','样品','pending','system-bootstrap','{}');
      INSERT INTO senche.wf_form_schema(id,name,state) VALUES ('form','审核单','active');
      INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot) VALUES ('form/1','form',1,'{"fields":[]}');
      UPDATE senche.wf_form_schema SET active_version_id='form/1' WHERE id='form';
      INSERT INTO senche.wf_definition(id,name,state) VALUES ('flow','审核流程','active');`);
    await db.query("INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('flow/1','flow',1,$1)", [JSON.stringify(graph)]);
    await db.query("UPDATE senche.wf_definition SET active_version_id='flow/1' WHERE id='flow'");
    const started = await transaction(db, (tx) =>
      startFlowInstance(tx, { userId: 'system-bootstrap', clientScope: 'web' }, { sampleId: 'sample', definitionId: 'flow' }),
    );
    assert.equal(started.expectedVersion, 2);
    const assigned = await db.query('SELECT assignee_role_id,status FROM senche.wf_task WHERE instance_id=$1 ORDER BY assignee_role_id', [started.instanceId]);
    assert.deepEqual(assigned.rows, [
      { assignee_role_id: 'pricing_food', status: 'active' },
      { assignee_role_id: 'quality_control', status: 'active' },
    ]);
    const result = await transaction(db, (tx) =>
      executeFlowAction(tx, { userId: 'quality', clientScope: 'web' }, {
        sampleId: 'sample', nodeKey: 'review', actionType: 'approve', expectedVersion: 2, payload: {},
      }),
    );
    assert.equal(result.expectedVersion, 3);
    const completed = await db.query('SELECT assignee_role_id,status FROM senche.wf_task WHERE instance_id=$1 ORDER BY assignee_role_id', [started.instanceId]);
    assert.deepEqual(completed.rows, [
      { assignee_role_id: 'pricing_food', status: 'completed' },
      { assignee_role_id: 'quality_control', status: 'completed' },
    ]);
    await assert.rejects(
      transaction(db, (tx) =>
        executeFlowAction(tx, { userId: 'pricing', clientScope: 'web' }, {
          sampleId: 'sample', nodeKey: 'review', actionType: 'approve', expectedVersion: 2, payload: {},
        }),
      ),
      /CONFLICT_VERSION_MISMATCH/,
    );
  });
});
