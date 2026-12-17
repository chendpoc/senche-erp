import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';
import { migrate } from '../packages/database/src/migrate.ts';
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
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,review_status) VALUES ('rpc','rpc','样品','N4_CONFIRM_MEETING','system-bootstrap','approved');
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES ('i','rpc','standard-sample-v21/1','active','{"activeNodes":["N4_CONFIRM_MEETING"],"completedNodes":["N1_SUBMIT","N2_WAREHOUSE_IN","N3_SAMPLE_AUDIT","N4_PRE_PRICING"]}',true,'N4_CONFIRM_MEETING');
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
      await assert.rejects(
        rpc(null, null, null, null, randomBytes(32).toString('hex')),
        /SESSION_REVOKED/,
      );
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
      await db.query("UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='manager'");
      await assert.rejects(rpc(), /UNAUTHORIZED|FORBIDDEN|SESSION_REVOKED/);
    });
  },
);
