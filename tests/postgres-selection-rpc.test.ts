import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { executeFlowAction } from '../packages/database/src/flow-runtime.ts';
import { selectionRpc } from '../packages/database/src/selection-rpc.ts';
import { selectionPlan, selectionView } from '../packages/database/src/selection-plan.ts';

test(
  'selection RPC checks web access, stamps, idempotency and frozen state',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const access = randomBytes(32).toString('hex');
      await db.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)', [testWorkspaceId]);
      await db.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('manager','system-bootstrap','warehouse_manager') ON CONFLICT DO NOTHING;
      INSERT INTO senche.wf_form_schema(id,name,state) VALUES ('contract','合同','active'), ('quote','报价','active');
      INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot)
        SELECT id,id,1,'{"fields":[{"field_key":"field_file","type":"file","label":"凭证","storage_target":"extra:field_file"},
          {"field_key":"field_name","type":"short_text","label":"名称","validation":{"required":true},"storage_target":"extra:field_name"}]}'::jsonb
        FROM senche.wf_form_schema WHERE id IN ('contract','quote');
      INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot)
        SELECT 'test-flow',definition_id,number+1,jsonb_set(snapshot,'{nodes}',(
          SELECT jsonb_agg(CASE WHEN n->>'node_key'='N4_CONFIRM_MEETING' THEN n||'{"form_bindings":[
            {"title":"合同","scope":"sample","form_version_id":"contract","required":true,"role_id":"warehouse_manager"},
            {"title":"报价","scope":"sample","form_version_id":"quote","required":true,"role_id":"warehouse_manager"}]}'::jsonb ELSE n END)
          FROM jsonb_array_elements(snapshot->'nodes') n))
        FROM senche.wf_definition_version WHERE id=(SELECT active_version_id FROM senche.wf_definition WHERE id='standard-sample-v21');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status) VALUES ('rpc','rpc','样品','N4_CONFIRM_MEETING','system-bootstrap','approved');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES ('i','rpc','test-flow','active','{"activeNodes":["N4_CONFIRM_MEETING"],"completedNodes":["N1_SUBMIT","N2_WAREHOUSE_IN","N3_SAMPLE_AUDIT","N4_PRE_PRICING"]}',true,'N4_CONFIRM_MEETING');
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_role_id,status)
      VALUES ('confirm','i','N4_CONFIRM_MEETING','warehouse_manager','active');`);
      await db.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at)
      VALUES('manager','system-bootstrap','web',$1,now()+interval '10 minutes')`,
        [access],
      );
      const rpc = async (
        body: object | null = null,
        key: string | null = null,
        stamp: string | null = null,
        change: object | null = null,
        hash = access,
      ) =>
        (
          await db.query('SELECT public.senche_selection_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result', [
            testWorkspaceId,
            hash,
            'web',
            null,
            'rpc',
            body,
            key,
            stamp,
            change,
          ])
        ).rows[0].result;
      await assert.rejects(rpc(null, null, null, null, randomBytes(32).toString('hex')), /SESSION_REVOKED/);
      const names = [
        'workspace',
        'access_hash',
        'client',
        'app_id',
        'sid',
        'body',
        'request_key',
        'stamp',
        'change',
      ];
      const request: typeof fetch = async (url, options) => {
        assert.ok(String(url).endsWith('/rpc/senche_selection_v1'));
        const args = JSON.parse(String(options?.body));
        try {
          const result = await db.query(
            'SELECT public.senche_selection_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) result',
            names.map((name) => args[name]),
          );
          return Response.json(result.rows[0].result);
        } catch (error) {
          const cause = error as { code: string; message: string };
          return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
        }
      };
      const run = (input?: object, key?: string) =>
        selectionRpc('fixture', testWorkspaceId, access, 'web', 'rpc', input, key, undefined, request);
      assert.equal((await run())?.nodeKey, 'N4_CONFIRM_MEETING');
      const initial = (await rpc()).snapshot;
      const first = selectionView(initial);
      assert.equal(first.boundForms.length, 2);
      const advance = {
        sampleId: 'rpc',
        nodeKey: first.nodeKey,
        expectedVersion: first.expectedVersion,
        actionType: 'submit',
        payload: {},
      };
      await assert.rejects(run(advance, 'before-forms'), { code: 'FIELD_REQUIRED' });
      await assert.rejects(
        transaction(db, (tx) => executeFlowAction(tx, initial.actor, advance)),
        { code: 'FIELD_REQUIRED' },
      );
      const send = {
        ...advance,
        formVersionId: 'contract',
        formRevision: 0,
        taskId: 'confirm',
        payload: { field_name: '合同A' },
      };
      const other = { ...initial, roleIds: ['internal_buyer'] };
      assert.deepEqual(selectionView(other).boundForms, []);
      assert.throws(() => selectionPlan(other, send), { code: 'FORBIDDEN' });
      const file = 'cloud://fixture/contract.pdf';
      const attached = { ...send, payload: { ...send.payload, field_file: [file] } };
      await assert.rejects(run(attached, 'denied-file'), { code: 'FORBIDDEN' });
      await db.query(
        `INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes,sample_id)
        VALUES('contract','system-bootstrap',$1,'application/pdf',50,'rpc')`,
        [file],
      );
      const quote = { ...send, formVersionId: 'quote', payload: { field_name: '报价' } };
      const opened = await rpc(quote, 'quote-1');
      const saved = await run(attached, 'contract-1');
      assert.equal(saved?.boundForms[0].formRevision, 1);
      await db.query(`INSERT INTO senche.sys_user(id,name,status) VALUES('reader','复核人','active'),('other','无表权限','active');
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
          ('reader-role','reader','warehouse_manager'),('other-role','other','super_admin')`);
      const download = async (id: string) =>
        (
          await db.query(
            "SELECT senche.stage_material_v1($1,$2,'web','uploads.download',jsonb_build_object('object_key',$3::text),NULL,NULL) result",
            [testWorkspaceId, id, file],
          )
        ).rows[0].result;
      assert.equal((await download('reader')).mime, 'application/pdf');
      await assert.rejects(download('other'), /FORBIDDEN/);
      await assert.rejects(run(send, 'stale-contract'), { code: 'CONFLICT_VERSION_MISMATCH' });
      // A separate task-local form revision remains valid after another contributor submits.
      await rpc(quote, 'quote-1', opened.stamp, selectionPlan(opened.snapshot, quote));
      const { snapshot, stamp } = await rpc();
      const view = selectionView(snapshot);
      assert.equal(view.nodeKey, 'N4_CONFIRM_MEETING');
      const body = {
        sampleId: 'rpc',
        nodeKey: view.nodeKey,
        expectedVersion: view.expectedVersion,
        actionType: 'submit',
        payload: {},
      };
      const change = selectionPlan(snapshot, body);
      const key = 'confirm-meeting-01';
      await assert.rejects(rpc(body, key, '0'.repeat(64), change), /CONFLICT|VERSION/);
      assert.equal((await run(body, key))?.nodeKey, 'N5_PRODUCT_MEETING');
      assert.equal((await run(body, key))?.nodeKey, 'N5_PRODUCT_MEETING');
      const after = selectionView((await rpc()).snapshot);
      assert.equal(after.nodeKey, 'N5_PRODUCT_MEETING');
      assert.equal(after.history.length, 1);
      const edited = await run({ ...send, formRevision: 1, payload: { field_name: '合同B' } }, 'contract-2');
      assert.deepEqual(
        edited?.boundForms[0].history.map((r) => r.values.field_name),
        ['合同B', '合同A'],
      );
      assert.deepEqual(edited?.boundForms[0].history[0].values.field_file, [file]);
      assert.equal(
        (await db.query("SELECT extra_data ? 'field_name' leaked FROM senche.biz_sample WHERE id='rpc'"))
          .rows[0].leaked,
        false,
      );
      assert.equal(after.expectedVersion, view.expectedVersion + 1);
      assert.equal(
        (
          await db.query(
            "SELECT count(*)::int n FROM senche.preparation_event WHERE sample_id='rpc' AND status='ready'",
          )
        ).rows[0].n,
        1,
      );
      await assert.rejects(rpc(body, 'confirm-meeting-02', stamp, change), /CONFLICT|VERSION/);
      const updated = await run(
        {
          ...body,
          nodeKey: 'N5_PRODUCT_MEETING',
          actionType: 'update',
          expectedVersion: edited?.expectedVersion,
          payload: { meeting_feedback: '样品有待优化' },
        },
        'meeting-1',
      );
      assert.equal(updated?.fields.find((f) => f.field_key === 'meeting_feedback')?.value, '样品有待优化');
      assert.equal(
        (
          await db.query(
            "SELECT extra_data ? 'meeting_feedback' leaked FROM senche.biz_sample WHERE id='rpc'",
          )
        ).rows[0].leaked,
        false,
      );
      const returned = await run({ sampleId: 'rpc', nodeKey: 'N5_PRODUCT_MEETING', expectedVersion: updated!.expectedVersion, actionType: 'reject', payload: {}, comment: '补充检测报告' }, 'meeting-return');
      assert.equal(returned?.nodeKey, 'N4_CONFIRM_MEETING');
      await db.query("UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='manager'");
      await assert.rejects(rpc(), /UNAUTHORIZED|FORBIDDEN|SESSION_REVOKED/);
    });
  },
);
