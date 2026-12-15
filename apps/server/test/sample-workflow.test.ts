import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createPool } from '@senche/database/database';
import { migrate } from '@senche/database/migrate';
import { createApp } from '../src/main.js';
import type { NativeStorage } from '../src/native-storage.js';

test(
  'sample workflow HTTP keeps field writes, attachments, idempotency and version conflicts in one runtime',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const database = 'sample_workflow_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const origin = 'https://erp.example.test';
    const access = randomBytes(32).toString('hex');
    const env = {
      DATABASE_URL: url.href,
      SENCHE_WORKSPACE_ID: workspace,
      SENCHE_PUBLIC_ORIGIN: origin,
      SENCHE_PHONE_BINDING_SECRET: 'sample-workflow-test-secret'.repeat(2),
    };
    const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      await migrate(pool);
      await pool.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('${workspace}');
       UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
       INSERT INTO senche.biz_sample(id,code,name,status,owner_id,extra_data)
         VALUES ('sample','S-1','流程样品','pending','system-bootstrap','{"submitterId":"system-bootstrap"}');
       INSERT INTO senche.wf_definition(id,name,state) VALUES ('flow','流程','active');
       INSERT INTO senche.wf_form_schema(id,name) VALUES ('form','表单');`);
      await pool.query(
        "INSERT INTO senche.wf_form_version(id,schema_id,number,snapshot) VALUES ('form/1','form',1,$1)",
        [
          JSON.stringify({
            fields: [
              {
                field_key: 'note',
                label: '备注',
                type: 'short_text',
                storage_target: 'extra:note',
                excel_column_key: 'Note',
              },
              {
                field_key: 'doc',
                label: '附件',
                type: 'file',
                storage_target: 'extra:doc',
                excel_column_key: 'Doc',
              },
            ],
          }),
        ],
      );
      await pool.query(
        "INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES ('flow/1','flow',1,$1)",
        [
          JSON.stringify({
            nodes: [
              {
                node_key: 'start',
                title: '买手提报',
                kind: 'start',
                stage_code: 'start',
                assignee_policy: { kind: 'owner' },
                form_version_id: 'form/1',
                allowed_actions: ['submit', 'update'],
                field_permissions: { note: 'editable', doc: 'editable' },
                auto_advance_when_complete: false,
              },
              {
                node_key: 'end',
                title: '完成',
                kind: 'end',
                stage_code: 'end',
                assignee_policy: { kind: 'owner' },
                allowed_actions: [],
                field_permissions: {},
                auto_advance_when_complete: false,
              },
            ],
            transitions: [{ from: 'start', to: 'end' }],
          }),
        ],
      );
      await pool.query(`INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
       VALUES ('instance','sample','flow/1','active','{"activeNodes":["start"],"completedNodes":[]}',true,'start');
       INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_user_id,status)
         VALUES ('task','instance','start','system-bootstrap','active');
       UPDATE senche.wf_definition SET active_version_id='flow/1' WHERE id='flow';`);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,expires_at,client_scope,token_version)
       SELECT 'sample-workflow-token',id,$1,now()+interval '15 minutes','web',token_version FROM senche.sys_user WHERE id='system-bootstrap'`,
        [createHash('sha256').update(access).digest('hex')],
      );
      Object.assign(process.env, env);
      app = await createApp();
      const runtime = app.get<{ nativeStorage?: NativeStorage }>('SENCHE_RUNTIME');
      runtime.nativeStorage = {
        async upload(path: string) {
          return 'cloud://fixture/' + path;
        },
        async temporaryUrl() {
          return 'https://fixture.invalid/file';
        },
        async remove() {},
      };
      await app.listen(0, '127.0.0.1');
      const base = (await app.getUrl()) + '/api/';
      async function api(path: string, method = 'GET', body?: unknown, key = randomUUID()) {
        const response = await fetch(base + path, {
          method,
          headers: {
            origin,
            'content-type': 'application/json',
            cookie: 'senche_access=' + access,
            'x-idempotency-key': key,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      }

      const workspaceResult = await api('samples/sample/workspace');
      assert.equal(workspaceResult.status, 200, JSON.stringify(workspaceResult.body));
      assert.equal(workspaceResult.body.data.flow.nodes[0].state, 'current');
      const current = await api('samples/sample/workflow');
      assert.equal(current.status, 200, JSON.stringify(current.body));
      assert.equal(current.body.data.expectedVersion, 1);
      assert.deepEqual(current.body.data.allowedActions, ['submit', 'update']);

      const update = {
        sampleId: 'sample',
        nodeKey: 'start',
        actionType: 'update',
        expectedVersion: 1,
        payload: { note: 'Web 写入' },
      };
      const key = randomUUID();
      const first = await api('samples/sample/workflow', 'POST', update, key);
      const replay = await api('samples/sample/workflow', 'POST', update, key);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.equal(first.body.data.expectedVersion, 2);
      assert.deepEqual(replay.body, first.body);
      const conflict = await api('samples/sample/workflow', 'POST', {
        ...update,
        payload: { note: '旧版本写入' },
      });
      assert.equal(conflict.status, 409);

      const uploaded = await api('samples/sample/workflow/attachments', 'POST', {
        sampleId: 'sample',
        nodeKey: 'start',
        fieldKey: 'doc',
        expectedVersion: 2,
        payload: {},
        fileName: 'report.pdf',
        contentBase64: Buffer.from('%PDF-1.4 sample').toString('base64'),
      });
      assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body));
      assert.match(uploaded.body.data.fileId, /^cloud:\/\/fixture\/workflow\//);
      const withAttachment = await api('samples/sample/workflow', 'POST', {
        ...update,
        expectedVersion: 2,
        payload: { doc: uploaded.body.data.fileId },
      });
      assert.equal(withAttachment.status, 201, JSON.stringify(withAttachment.body));
      assert.equal(withAttachment.body.data.expectedVersion, 3);
      assert.equal(withAttachment.body.data.history.length, 2);
    } finally {
      if (app) await app.close();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
