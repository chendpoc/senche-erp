import { createTestActor } from './helpers/postgres.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import {
  dispatchFlowDefinition,
  validateFlowTopology,
} from '../packages/database/src/flow-definition.ts';
import type {
  FlowDefinition,
  FormSchema,
  NodeConfig,
} from '../packages/database/src/flow-fields.ts';
const form: FormSchema = {
  fields: [
    {
      field_key: 'fixture_note',
      label: 'Note',
      type: 'short_text',
      storage_target: 'extra:fixture_note',
      excel_column_key: 'fixture_note',
    },
  ],
};
function node(id: string, kind: NodeConfig['kind']): NodeConfig {
  return {
    node_key: id,
    kind,
    title: id,
    stage_code: id,
    allowed_actions: [],
    field_permissions: {},
    assignee_policy: { kind: 'owner' },
  };
}
function graph(v: string): FlowDefinition {
  return {
    nodes: [
      node('open', 'start'),
      {
        ...node('write', 'task'),
        form_version_id: v,
        allowed_actions: ['submit'],
        field_permissions: { fixture_note: 'editable' },
      },
      node('done', 'end'),
    ],
    transitions: [
      { from: 'open', to: 'write' },
      { from: 'write', to: 'done' },
    ],
  };
}
test('workflow publish rejects invalid topology and references', () => {
  const forms = new Map([['v1', form]]),
    valid = graph('v1');
  assert.deepEqual(validateFlowTopology(valid, forms), valid);
  assert.throws(() => validateFlowTopology({ ...valid, nodes: valid.nodes.slice(1) }, forms), {
    code: 'INVALID_TOPOLOGY',
  });
  assert.throws(
    () => validateFlowTopology({ ...valid, nodes: [...valid.nodes, node('isolated', 'end')] }, forms),
    { code: 'INVALID_TOPOLOGY' },
  );
  assert.throws(
    () =>
      validateFlowTopology(
        { ...valid, transitions: [...valid.transitions, { from: 'write', to: 'open' }] },
        forms,
      ),
    { code: 'INVALID_TOPOLOGY' },
  );
  assert.throws(
    () =>
      validateFlowTopology(
        {
          ...valid,
          transitions: [
            { from: 'open', to: 'write', when: { field: 'bad', op: 'equals', value: 'x' } },
            valid.transitions[1],
          ],
        },
        forms,
      ),
    { code: 'CONDITION_FIELD_UNKNOWN' },
  );
  assert.throws(() => validateFlowTopology(graph('missing'), forms), { code: 'FORM_VERSION_INVALID' });
  assert.throws(
    () =>
      validateFlowTopology(
        { ...valid, transitions: [...valid.transitions, { from: 'write', to: 'open', rework: true }] },
        forms,
      ),
    { code: 'INVALID_TOPOLOGY' },
  );
});

test(
  'PG form and workflow publishing freezes versions, keeps active pointer, rejects stale, archives and enforces permissions',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!),
      control = createPool({ DATABASE_URL: url.href });
    const database = 'designer_' + randomUUID().replaceAll('-', '');
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href }),
      actor = createTestActor();
    const call = (name: string, input: unknown) =>
      transaction(pool, (tx) => dispatchFlowDefinition(tx, actor, name, input)) as Promise<{id:string;version:number;number:number;state:string;snapshot:unknown;rows:unknown[]}>;
    try {
      await migrate(pool);
      await assert.rejects(call('form.list', {}), { status: 403 });
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      const formId = 'designer-test-form';
      const f1 = await call('form.saveDraft', { formId, name: 'Form', expectedVersion: 0, draft: form });
      const fv1 = await call('form.publish', { formId, expectedVersion: f1.version });
      assert.equal(fv1.number, 1);
      const f2 = await call('form.saveDraft', {
        formId,
        name: 'Form',
        expectedVersion: fv1.version,
        draft: { fields: [{ ...form.fields[0], label: 'Updated' }] },
      });
      assert.equal(f2.active_version_id, fv1.id);
      const fv2 = await call('form.publish', { formId, expectedVersion: f2.version });
      assert.equal(fv2.number, 2);
      assert.deepEqual((await call('form.getVersion', { versionId: fv1.id })).snapshot, form);
      const multi=graph(fv1.id);
      multi.nodes[1].assignee_policy={kind:'role',id:'internal_buyer',routes:{
        internal_buyer:'internal_buyer',retired_role:'retired_role',
      }};
      const unsafe = await call('workflow.saveDraft',{
        definitionId:'multi-role-draft',name:'Multi',expectedVersion:0,draft:multi,
      });
      await assert.rejects(call('workflow.publish',{
        definitionId:'multi-role-draft',expectedVersion:unsafe.version,
      }), {code:'ASSIGNEE_INVALID'});
      const definitionId = 'designer-test-process';
      const w = await call('workflow.saveDraft', {
        definitionId,
        name: 'Flow',
        expectedVersion: 0,
        draft: graph(fv1.id),
      });
      const attempted = await Promise.allSettled(
        [1, 2].map(() => call('workflow.publish', { definitionId, expectedVersion: w.version })),
      );
      assert.equal(attempted.filter((r) => r.status === 'fulfilled').length, 1);
      const failed = attempted.find((r) => r.status === 'rejected');
      assert.equal(failed?.reason.code, 'CONFLICT_VERSION_MISMATCH');
      const first = attempted.find((r) => r.status === 'fulfilled')!.value;
      const next = await call('workflow.saveDraft', {
        definitionId,
        name: 'Flow',
        expectedVersion: first.version,
        draft: graph(fv2.id),
      });
      const second = await call('workflow.publish', { definitionId, expectedVersion: next.version });
      assert.deepEqual((await call('workflow.getVersion', { versionId: first.id })).snapshot, graph(fv1.id));
      assert.equal((await call('workflow.listVersions', { definitionId })).rows.length, 2);
      const archived = await call('workflow.archive', { definitionId, expectedVersion: second.version });
      assert.equal(archived.state, 'archived');
      await assert.rejects(call('workflow.publish', { definitionId, expectedVersion: archived.version }), {
        code: 'DEFINITION_ARCHIVED',
      });
      const invalid = await call('form.saveDraft', {
        formId: 'collision',
        name: 'Collision',
        expectedVersion: 0,
        draft: { fields: [{ ...form.fields[0], storage_target: 'extra:another' }] },
      });
      await assert.rejects(call('form.publish', { formId: 'collision', expectedVersion: invalid.version }), {
        code: 'FIELD_MAPPING_CONFLICT',
      });
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + database);
      await control.end();
    }
  },
);
