import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';

test('receipt templates bind to the sample version and reinspection preserves independent evidence',
  { skip: !process.env.PG_TEST_URL }, async () => {
    await withIsolatedPg(async db => {
      await migrate(db);
      await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('m','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
        INSERT INTO senche.wf_form_schema(id,name,state) VALUES ('receive','收样','active'), ('qc','质检','active');
        INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot)
          SELECT id,id,1,'{"fields":[{"field_key":"field_score","label":"评分","type":"number",
            "storage_target":"extra:field_score","validation":{"required":true,"min":0,"max":100}}]}'::jsonb
          FROM senche.wf_form_schema WHERE id IN ('receive','qc');
        INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot)
          SELECT 'batch-flow',definition_id,number+1,jsonb_set(snapshot,'{nodes}',(
            SELECT jsonb_agg(CASE WHEN n->>'node_key'='N2_WAREHOUSE_IN' THEN n||
              '{"receipt_form_version_id":"receive","inspection_form_version_id":"qc"}'::jsonb ELSE n END)
            FROM jsonb_array_elements(snapshot->'nodes') n))
          FROM senche.wf_definition_version WHERE id=(SELECT active_version_id FROM senche.wf_definition WHERE id='standard-sample-v21');
        INSERT INTO senche.biz_sample(id,code,name,status,owner_id) VALUES ('a','a','样品','N2_WAREHOUSE_IN','system-bootstrap');
        INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
          VALUES ('i','a','batch-flow','active','{"activeNodes":["N2_WAREHOUSE_IN"]}',true,'N2_WAREHOUSE_IN');
        INSERT INTO senche.biz_material_upload(id,actor_id,sample_id,object_key,staging_key,mime,bytes,status)
          VALUES ('x','system-bootstrap','a','sheet.xlsx','stage-x','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',20,'ready'),
            ('d','system-bootstrap','a','report.doc','stage-d','application/msword',20,'ready');`);
      const apply = async (op: string, data: object) =>
        (await db.query("SELECT senche.stage_inbound_v1('system-bootstrap',$1,$2) result", ['inbound.' + op, data])).rows[0].result;
      const receive = { sampleId: 'a', quantity: 2 };
      await assert.rejects(apply('receipts', receive), /INVALID_ARGUMENT/);
      await assert.rejects(apply('receipts', { ...receive, formVersionId: 'qc', formValues: { field_score: 1 } }), /INVALID_ARGUMENT/);
      const receipt = await apply('receipts', { ...receive, formVersionId: 'receive', formValues: { field_score: 0 },
        evidenceFiles: ['sheet.xlsx'] });
      const inspection = { receiptBatchId: receipt.id, version: receipt.version, formVersionId: 'qc' };
      await assert.rejects(apply('inspect', { ...inspection, outcome: 'passed', formValues: { field_score: 110 } }), /INVALID_ARGUMENT/);
      const failed = await apply('inspect', { ...inspection, outcome: 'failed', reason: '破损',
        formValues: { field_score: 20 }, evidenceFiles: ['report.doc'] });
      await apply('inspect', { ...inspection, version: failed.version, outcome: 'passed', formValues: { field_score: 92 } });
      const rows = (await apply('batches', { sampleId: 'a' })).rows;
      assert.equal(rows.length, 1);
      assert.deepEqual(rows[0].formValues, { field_score: 0 });
      assert.deepEqual(rows[0].evidenceFiles, ['sheet.xlsx']);
      assert.equal(rows[0].evidenceMime['sheet.xlsx'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      assert.equal(rows[0].inspections[0].evidenceMime['report.doc'], 'application/msword');
      assert.equal(rows[0].form_values, undefined);
      assert.deepEqual(rows[0].inspections[0].evidenceFiles, ['report.doc']);
      assert.deepEqual(rows[0].inspections[0].formValues, { field_score: 20 });
      assert.deepEqual(rows[0].inspections[1].formValues, { field_score: 92 });
      const detail = (await db.query(`SELECT senche.stage_sample_workspace_v1('system-bootstrap','{"workspace":true,"id":"a"}') data`)).rows[0].data;
      assert.equal(detail.sample.intake.receiptForm.id, 'receive');
      assert.equal(detail.sample.intake.inspectionForm.id, 'qc');
      assert.deepEqual(detail.batches[0].inspections, rows[0].inspections);
      assert.deepEqual(detail.batches[0].formValues, rows[0].formValues);
    });
  });
