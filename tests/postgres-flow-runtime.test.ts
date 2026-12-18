import { createTestActor, createTestSample, withIsolatedPg } from './helpers/postgres.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { transaction } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import {
  dispatchFlowRuntime,
  assignIntakeIdentifiers,
  executeFlowAction,
  previewFlowAction,
  startFlowInstance,
  legacyFlowProjection,
} from '../packages/database/src/flow-runtime.ts';
import type { NodeConfig, FormSchema } from '../packages/database/src/flow-fields.ts';

test(
  'pinned runtime enforces field permissions, roles, rework, fork/join, attachment scope and concurrent version checks',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (db) => {
      await migrate(db);
      const actor = createTestActor();
      const form: FormSchema = {
        fields: [
          {
            field_key: 'title',
            label: 'Title',
            type: 'short_text',
            storage_target: 'column:name',
            excel_column_key: 'Title',
            validation: { required: true },
          },
          {
            field_key: 'note',
            label: 'Note',
            type: 'short_text',
            storage_target: 'extra:note',
            excel_column_key: 'Note',
            validation: { required: true },
          },
          {
            field_key: 'doc',
            label: 'Document',
            type: 'file',
            storage_target: 'extra:doc',
            excel_column_key: 'Doc',
          },
          {
            field_key: 'buyer_id',
            label: 'Owner',
            type: 'short_text',
            storage_target: 'column:owner_id',
            excel_column_key: 'Owner',
          },
        ],
      };
      const n = (
        node_key: string,
        kind: NodeConfig['kind'],
        actions: NodeConfig['allowed_actions'] = [],
        policy: NodeConfig['field_permissions'] = {},
      ): NodeConfig => ({
        node_key,
        title: node_key,
        kind,
        stage_code: node_key,
        assignee_policy: { kind: 'owner' },
        form_version_id: actions.length ? 'fv' : null,
        allowed_actions: actions,
        field_permissions: policy,
      });
      const graph = {
        nodes: [
          n('start', 'start', ['submit', 'supplement', 'update'], {
            title: 'editable',
            note: 'supplement_only',
            doc: 'editable',
            buyer_id: 'hidden',
          }),
          n('fork', 'parallel_fork'),
          n('a', 'task', ['submit'], { title: 'readonly' }),
          n('b', 'task', ['submit'], { title: 'readonly' }),
          n('join', 'parallel_join'),
          n('approval', 'approval', ['approve', 'reject'], {
            title: 'readonly',
          }),
          n('end', 'end'),
        ],
        transitions: [
          { from: 'start', to: 'fork' },
          { from: 'fork', to: 'a' },
          { from: 'fork', to: 'b' },
          { from: 'a', to: 'join' },
          { from: 'b', to: 'join' },
          { from: 'join', to: 'approval' },
          { from: 'approval', to: 'end' },
          { from: 'approval', to: 'start', rework: true },
        ],
      };
      await transaction(db, async (tx) => {
        await tx.query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'");
        await tx.query("INSERT INTO wf_definition(id,name,state) VALUES ('runtime','Runtime','active')");
        await tx.query("INSERT INTO wf_form_schema(id,name) VALUES ('f','Form')");
        await tx.query("INSERT INTO wf_form_version(id,schema_id,number,snapshot) VALUES ('fv','f',1,$1)", [
          JSON.stringify(form),
        ]);
        await tx.query(
          "INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES ('v1','runtime',1,$1)",
          [JSON.stringify(graph)],
        );
        await tx.query("UPDATE wf_definition SET active_version_id='v1' WHERE id='runtime'");
        await createTestSample(tx, { id: 's', code: 'S', name: 'example', status: 'pending', ownerId: 'system-bootstrap' });
      });
      const call = (action: string, input: unknown) =>
        transaction(db, (tx) => dispatchFlowRuntime(tx, actor, 'workflow.' + action, input));
      const view = () =>
        call('currentNode', { sampleId: 's' }) as Promise<{ history: { comment: string }[] }>;
      const run = (
        nodeKey: string,
        expectedVersion: number,
        actionType: string,
        payload: Record<string, unknown> = {},
        comment?: string,
      ) =>
        transaction(db, (tx) =>
          executeFlowAction(tx, actor, {
            sampleId: 's',
            nodeKey,
            expectedVersion,
            actionType,
            payload,
            comment,
          }),
        );
      const start = await transaction(db, (tx) =>
        startFlowInstance(tx, actor, {
          sampleId: 's',
          definitionId: 'runtime',
        }),
      );
      assert.equal(start?.expectedVersion, 2);
      assert.ok(!JSON.stringify(start?.fields).includes('buyer_id'));
      await assert.rejects(run('start', 2, 'submit'), {
        code: 'FIELD_REQUIRED',
      });
      for (const action of [previewFlowAction, executeFlowAction]) {
        await assert.rejects(
          transaction(db, async (tx) => {
            await tx.query("UPDATE sys_role_menu SET deleted_at=now() WHERE menu_id='sample:list:view'");
            return action(tx, actor, {
              sampleId: 's', nodeKey: 'start', expectedVersion: 2, actionType: 'update', payload: { note: 'hidden' },
            });
          }),
          { code: 'FORBIDDEN' },
        );
      }
      await assert.rejects(run('start', 2, 'update', { buyer_id: 'hacker' }), {
        code: 'FIELD_HIDDEN',
      });
      await assert.rejects(run('start', 2, 'update', { doc: 'cloud://unowned/file.pdf' }), {
        code: 'FILE_FORBIDDEN',
      });
      const upload = (await transaction(db, (tx) =>
        dispatchFlowRuntime(
          tx,
          actor,
          'workflow.uploadAttachment',
          {
            sampleId: 's',
            nodeKey: 'start',
            fieldKey: 'doc',
            fileName: 'report.pdf',
            contentBase64: Buffer.from('%PDF-1.4 test').toString('base64'),
          },
          async () => 'cloud://fixture/report.pdf',
        ),
      )) as { fileId: string };
      await run('start', 2, 'update', { doc: upload.fileId });
      const incoming = {
        sampleId: 's',
        nodeKey: 'start',
        expectedVersion: 3,
        actionType: 'supplement',
        payload: { note: 'recorded' },
      };
      const preview = await transaction(db, (tx) => previewFlowAction(tx, actor, incoming));
      assert.deepEqual(preview.field_diffs, [{ field_key: 'note', old_value: null, new_value: 'recorded' }]);
      const both = await Promise.allSettled([
        transaction(db, (tx) => executeFlowAction(tx, actor, incoming, 'excel_import')),
        transaction(db, (tx) => executeFlowAction(tx, actor, incoming, 'excel_import')),
      ]);
      assert.equal(both.filter((r) => r.status === 'fulfilled').length, 1);
      assert.equal(both.find((r) => r.status === 'rejected')?.reason.code, 'CONFLICT_VERSION_MISMATCH');
      await assert.rejects(run('start', 4, 'update', { note: 'rewrite' }), {
        code: 'FIELD_SUPPLEMENT_ONLY',
      });
      await transaction(db, async (tx) => {
        await tx.query(
          "INSERT INTO wf_definition_version(id,definition_id,number,snapshot) VALUES ('v2','runtime',2,$1)",
          [JSON.stringify({ ...graph, nodes: [] })],
        );
        await tx.query("UPDATE wf_definition SET active_version_id='v2' WHERE id='runtime'");
        const project = await legacyFlowProjection(tx, actor, ['super_admin'], ['s']);
        const snapshot = project({
          samples: [{ id: 's', ownerId: 'hidden-buyer' }, { id: 'unmanaged', name: 'Legacy sample' }],
          logs: [{ sampleId: 's', actor: 'hidden-buyer' }, { sampleId: 'unmanaged' }],
        }, 'getSnapshot');
        assert.equal(snapshot.samples[0].id, 's');
        assert.equal(snapshot.samples[0].workflowManaged, true);
        assert.deepEqual(snapshot.samples[1], { id: 'unmanaged', name: 'Legacy sample' });
        assert.deepEqual(snapshot.logs, [{ sampleId: 'unmanaged' }]);
        assert.doesNotMatch(JSON.stringify(snapshot), /hidden-buyer/);
        assert.throws(() => project({ sampleId: 's' }, 'resolveCode'), { code: 'QR_POLICY_REQUIRED' });
        assert.ok(
          !JSON.stringify(
            project(
              {
                sample: { id: 's', ownerId: 'secret', phone: '13800000000' },
                logs: ['secret'],
              },
              'getSample',
            ),
          ).includes('secret'),
        );
      });
      let current = await run('start', 4, 'submit');
      assert.deepEqual(
        current.activeNodes.map((n) => n.nodeKey),
        ['a', 'b'],
      );
      await run('a', 5, 'submit');
      current = await run('b', 6, 'submit');
      assert.deepEqual(
        current.activeNodes.map((n) => n.nodeKey),
        ['approval'],
      );
      await assert.rejects(run('approval', 7, 'reject'), {
        code: 'COMMENT_REQUIRED',
      });
      current = await run('approval', 7, 'reject', {}, '缺资料');
      assert.equal(current.activeNodes[0].status, 'needs_rework');
      const tasks = (await call('listTasks', { bucket: 'rework' })) as {
        rows: { nodeKey: string }[];
      };
      assert.equal(tasks.rows[0].nodeKey, 'start');
      assert.equal((await view()).history.at(-1)?.comment, '缺资料');
      const stored = await transaction(db, (tx) =>
        tx.query("SELECT source_client,field_diffs FROM wf_form_submission WHERE action_type='supplement'"),
      );
      assert.equal(stored.rows[0].source_client, 'excel_import');
      assert.deepEqual(stored.rows[0].field_diffs, preview.field_diffs);
      await transaction(db, async (tx) => {
        await tx.query("INSERT INTO biz_category(id,name) VALUES('fruit','水果'),('toy','玩具')");
        await tx.query(
          "INSERT INTO biz_sample(id,code,name,status,owner_id) VALUES ('fruit1','draft1','Apple','pending','system-bootstrap'),('fruit2','draft2','Pear','pending','system-bootstrap'),('toy1','draft3','Toy','pending','system-bootstrap')",
        );
      });
      const assign = (id: string, category: string) =>
        transaction(db, (tx) => assignIntakeIdentifiers(tx, id, category));
      await Promise.all([assign('fruit1', 'fruit'), assign('fruit2', 'fruit'), assign('toy1', 'toy')]);
      const numbers = () =>
        transaction(db, (tx) =>
          tx.query(
            "SELECT id,code,extra_data->>'qr_code' AS qr FROM biz_sample WHERE id IN ('fruit1','fruit2','toy1') ORDER BY id",
          ),
        );
      const issued = (await numbers()).rows;
      assert.equal(new Set(issued.map((r) => r.code)).size, 3);
      assert.equal(issued[0].code.split('-')[1], issued[1].code.split('-')[1]);
      assert.notEqual(issued[0].code.split('-')[1], issued[2].code.split('-')[1]);
      assert.match(issued[0].code, /^SY-C\d{4}-\d{6}$/);
      assert.equal(new Set(issued.map((r) => r.qr)).size, 3);
      await Promise.all([assign('fruit1', 'fruit'), assign('fruit1', 'toy')]);
      assert.deepEqual((await numbers()).rows, issued);
    });
  },
);
