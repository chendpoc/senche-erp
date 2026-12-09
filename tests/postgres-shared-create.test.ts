import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import { provisionGatewayAdmin, createGateway } from '../cloudfunctions/sencheWarehouse/postgres/gateway.mts';
import { approvedDemoWorkspaceId as workspace } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts';
import { handleBusinessRequest } from '../cloudfunctions/sencheWarehouse/postgres/bff.mts';
import { sharedCreate } from '../cloudfunctions/sencheWarehouse/postgres/shared-create.mts';

const require = createRequire(import.meta.url);
const { createHandler, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { phoneNumberFields } = require('../cloudfunctions/sencheWarehouse/membership.js');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type CreateReply = {
  ok: boolean;
  code?: string;
  data: { id: string; status: string };
};

test(
  'shared create persists exactly one sample, initial task, audit, QR and receipt across concurrent retries',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const db = 'senche_create_' + randomBytes(8).toString('hex');
    const control = createPool({ DATABASE_URL: url.href });
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      for (const role of ['anon', 'authenticated', 'service_role']) {
        if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      }
      for (const name of ['102_mp_warehouse_read', '103_web_session', '105_mp_create', '106_web_snapshot'])
        await pool.query(
          await readFile(
            new URL(
              '../cloudfunctions/sencheWarehouse/postgres/shared-sql/' + name + '.sql',
              import.meta.url,
            ),
            'utf8',
          ),
        );
      const openId = 'trusted-wx-fixture-member';
      const secret = 'test-create-phone-secret'.repeat(3);
      const phone = phoneNumberFields('13800000001', secret);
      await provisionGatewayAdmin(
        pool,
        {
          identityDigest: hash(openId),
          phoneHmac: phone.phoneHmac,
          maskedPhone: phone.phoneMasked,
        },
        workspace,
      );
      const ctx = {
        client: 'miniprogram' as const,
        openId,
        phoneSecret: secret,
        getPhoneNumber: async () => ({
          countryCode: '86',
          purePhoneNumber: '13800000001',
        }),
      };
      const gateway = createGateway(pool, workspace);
      const auth = await handleBusinessRequest(
        gateway,
        { action: 'auth.mpBindPhone', args: [{ code: 'code' }] },
        ctx,
        async () => null,
      );
      assert.ok(auth.ok, JSON.stringify(auth));
      const scope = {
        id: WORKSPACE_ID,
        memberId: auth.data.user.id,
        accountId: hash(openId),
      };
      const bridge: typeof fetch = async (_url, init) => {
        const p = JSON.parse(String(init?.body));
        try {
          const row = await pool.query(
            'SELECT public.senche_mp_create_v1($1,$2,$3,$4,$5,$6,$7,$8) AS result',
            [
              p.workspace,
              p.identity_hash,
              p.access_hash,
              p.request_id,
              p.operation,
              p.definition_id,
              p.expected,
              p.change,
            ],
          );
          return Response.json(row.rows[0].result);
        } catch (error) {
          const e = error as { code: string; message: string };
          if (e.code !== 'P0001') throw error;
          return Response.json({ code: e.code, message: e.message }, { status: 400 });
        }
      };
      let beforeCommit: (() => Promise<void>) | undefined;
      const handler = createHandler({
        read: assert.fail,
        commit: assert.fail,
        warehousePayloadLimit: Infinity,
        env: { SENCHE_WAREHOUSE_SIGNING_KEY: secret },
      });
      const call = (action: string, args: unknown[]) =>
        sharedCreate(
          { action, args },
          { ...ctx, accessToken: auth.data.access_token },
          workspace,
          'service-key',
          (read, commit) =>
            handler(
              { action, args },
              { APPID: APP_ID, OPENID: openId, ENV: 'fixture' },
              undefined,
              undefined,
              {
                read,
                commit: async (revision: number, encoded: string) => {
                  if (beforeCommit) await beforeCommit();
                  return commit(revision, encoded);
                },
              },
            ),
          bridge,
        ) as Promise<CreateReply>;
      // Create grants alone suffice, even if the same user cannot list the warehouse.
      await pool.query(
        "INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('create_only','建档','SELF')",
      );
      await pool.query(
        "INSERT INTO senche.sys_role_menu(id,role_id,menu_id) VALUES ('create_only:write','create_only','sample:record:create')",
      );
      await pool.query(
        "UPDATE senche.sys_user_role SET role_id='create_only' WHERE user_id=$1 AND role_id='super_admin'",
        [scope.memberId],
      );
      const fields = {
        name: '测试杯',
        category: ['家居生活', '杯壶器皿'],
        spec: '350 mL',
        quantity: 2,
        supplier: '厂家',
        carrier: '顺丰速运',
        trackingNo: 'TEST001',
        images: [],
      };
      const requestId = 'atomic-create-request-001';
      const args = [fields, '', requestId, { intent: 'createNew', scope }];
      const results = await Promise.all([call('saveSample', args), call('saveSample', args)]);
      for (const reply of results) assert.ok(reply.ok, JSON.stringify(reply));
      assert.equal(results[0].data.id, results[1].data.id);
      const {
        rows: [counts],
      } = await pool.query(
        `SELECT
      (SELECT count(*)::int FROM senche.biz_sample) samples,
      (SELECT count(*)::int FROM senche.wf_instance) instances,
      (SELECT count(*)::int FROM senche.wf_task WHERE node_id='N1_SUBMIT' AND assignee_user_id=$1) tasks,
      (SELECT count(*)::int FROM senche.sys_audit_log WHERE action='新增样品') logs,
      (SELECT count(*)::int FROM senche.gateway_warehouse_fragment WHERE path='["root","sampleQrTokens"]' AND entry<>'') qr`,
        [scope.memberId],
      );
      assert.deepEqual(counts, {
        samples: 1,
        instances: 1,
        tasks: 1,
        logs: 1,
        qr: 1,
      });
      const again = await call('sealCreateRequest', [requestId, scope]);
      assert.equal(again.data.status, 'committed');
      const closedId = 'atomic-create-request-002';
      const closed = await call('sealCreateRequest', [closedId, scope]);
      assert.equal(closed.data.status, 'rejectedFinal', JSON.stringify(closed));
      const retryClosed = await call('saveSample', [fields, '', closedId, args[3]]);
      assert.equal(retryClosed.data.status, 'rejectedFinal');
      const conflict = await call('saveSample', [{ ...fields, quantity: 4 }, '', requestId, args[3]]);
      assert.equal(conflict.code, 'CONFLICT');
      const invalid = await call('saveSample', [
        { ...fields, name: 'other', workflowDefinitionId: 'invalid' },
        '',
        'atomic-create-request-003',
        args[3],
      ]);
      assert.equal(invalid.ok, false);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM senche.biz_sample')).rows[0].n, 1);
      const graph = {
        nodes: [
          { node_key: 'START', kind: 'start', allowed_actions: [] },
          { node_key: 'NEXT', kind: 'task', allowed_actions: ['submit'] },
          { node_key: 'END', kind: 'end', allowed_actions: [] },
        ].map((n) => ({
          ...n,
          stage_code: n.node_key,
          title: n.node_key,
          field_permissions: {},
          assignee_policy: { kind: 'role', id: 'internal_buyer' },
        })),
        transitions: [
          { from: 'START', to: 'NEXT' },
          { from: 'NEXT', to: 'END' },
        ],
      };
      await pool.query("INSERT INTO senche.wf_definition(id,name) VALUES ('custom','自定义流程')");
      await pool.query(
        "INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('custom/1','custom',1,$1)",
        [graph],
      );
      await pool.query(
        "UPDATE senche.wf_definition SET state='active',active_version_id='custom/1' WHERE id='custom'",
      );
      const custom = await call('saveSample', [
        { ...fields, name: 'custom', workflowDefinitionId: 'custom' },
        '',
        'atomic-create-request-004',
        args[3],
      ]);
      assert.ok(custom.ok, JSON.stringify(custom));
      const instance = await pool.query(
        `SELECT i.state,i.current_node_key,t.assignee_role_id
      FROM senche.wf_instance i JOIN senche.wf_task t ON t.instance_id=i.id WHERE i.sample_id=$1`,
        [custom.data.id],
      );
      assert.deepEqual(instance.rows, [
        {
          state: { activeNodes: ['NEXT'], completedNodes: ['START'] },
          current_node_key: 'NEXT',
          assignee_role_id: 'internal_buyer',
        },
      ]);
      // Reject at the very last insert, after sample, audit, workflow, QR and counter writes.
      await pool.query(`CREATE FUNCTION senche.reject_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.path='["root","createRequests"]' AND NEW.entry LIKE '%-005' THEN
        RAISE EXCEPTION 'UNAVAILABLE'; END IF; RETURN NEW; END $$`);
      await pool.query(
        'CREATE TRIGGER reject_receipt BEFORE INSERT ON senche.gateway_warehouse_fragment FOR EACH ROW EXECUTE FUNCTION senche.reject_receipt()',
      );
      const attempted = await call('saveSample', [
        { ...fields, name: 'rollback' },
        '',
        'atomic-create-request-005',
        args[3],
      ]);
      assert.equal(attempted.ok, false);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM senche.biz_sample')).rows[0].n, 2);
      // Another member's sealed receipts consume the workspace quota without entering this member's view.
      await pool.query(`INSERT INTO senche.gateway_warehouse_fragment(path,entry,body)
        SELECT '["root","createRequests"]','/foreign:sealed-' || n,'{"status":"rejectedFinal","reason":"closedBeforeCommit"}'::jsonb
        FROM generate_series(1,127) n`);
      const full = await call('sealCreateRequest', ['atomic-create-request-007', scope]);
      assert.equal(full.data.status, 'pending');
      assert.equal(full.data.code, 'CAPACITY');
      const written = await pool.query(
        `SELECT 1 FROM senche.gateway_warehouse_fragment
        WHERE path='["root","createRequests"]' AND entry=$1`,
        ['/' + scope.memberId + ':atomic-create-request-007'],
      );
      assert.equal(written.rowCount, 0);
      beforeCommit = async () => {
        await pool.query('UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE token_digest=$1', [
          hash(auth.data.access_token),
        ]);
      };
      const revoked = await call('saveSample', [
        { ...fields, name: 'revoked' },
        '',
        'atomic-create-request-006',
        args[3],
      ]);
      assert.equal(revoked.code, 'UNAUTHORIZED');
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM senche.biz_sample')).rows[0].n, 2);
      assert.equal((await call('sealCreateRequest', [requestId, scope])).code, 'UNAUTHORIZED');
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  },
);
