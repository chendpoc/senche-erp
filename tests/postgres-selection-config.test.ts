import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { graphObject, parseForm } from '../packages/database/src/flow-fields.ts';
import { validateFlowTopology } from '../packages/database/src/flow-definition.ts';

test(
  'selection publication validates fixed routes, category forms and staffing and preserves old instances',
  { skip: !process.env.PG_TEST_URL },
  () =>
    withIsolatedPg(async (pool) => {
      await migrate(pool);
      const id = 'standard-sample-v21';
      async function run(op: string, input: object, write = false) {
        return (
          await pool.query(
            "SELECT senche.stage_material_v1('test','system-bootstrap','web',$1,$2,$3,$4) AS data",
            ['excel.workflow.' + op, input, write ? randomUUID() : null, write ? 'a'.repeat(64) : null],
          )
        ).rows[0].data;
      }
      await assert.rejects(run('options', {}), /FORBIDDEN/);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      const initial = await run('detail', { id });
      assert.equal(initial.hasDraftChanges, false);
      assert.equal(initial.roleCounts.warehouse_manager, 0);
      const seed = initial.draft;
      const originalSeed = (await pool.query("SELECT snapshot FROM senche.wf_definition_version WHERE id='standard-sample-v21/1'")).rows[0].snapshot;
      assert.ok(seed.nodes.find(n => n.node_key === 'N5_PRODUCT_MEETING').allowed_actions.includes('reject'));
      assert.ok(seed.transitions.some(e => e.from === 'N5_PRODUCT_MEETING' && e.to === 'N4_CONFIRM_MEETING' && e.rework));
      const first = { id, draft: graphObject.parse(seed), expectedVersion: initial.version };
      await assert.rejects(run('publish', first, true), /INVALID_ARGUMENT/);
      await pool.query(
        "INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('manager','system-bootstrap','warehouse_manager')",
      );
      await pool.query(
        "INSERT INTO senche.biz_sample(id,code,owner_id,status,name) VALUES ('sample','CONF','system-bootstrap','stage','测试')",
      );
      await pool.query(
        "INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state) VALUES ('inst','sample','standard-sample-v21/1','active','{}')",
      );
      const detail = await run('detail', { id });
      assert.equal(detail.inFlight, 1);
      assert.equal(detail.roleCounts.warehouse_manager, 1);
      const activeFormId = (
        await pool.query(
          "SELECT active_version_id FROM senche.wf_form_schema WHERE id='standard-sample-form'",
        )
      ).rows[0].active_version_id;
      const form = (await run('options', { ids: [activeFormId] }))[0];
      assert.equal(form.schemaId, 'standard-sample-form');
      const forms = new Map([[form.id, parseForm(form.snapshot)]]);
      validateFlowTopology(first.draft, forms);
      const published = await run('publish', first, true);
      await assert.rejects(
        run('archive', { id, expectedVersion: published.version }, true),
        /INVALID_ARGUMENT/,
      );
      // Exercise publication independently of the retired browser designer.
      const draft = graphObject.parse(seed);
      const index = draft.transitions.findIndex((e) => e.from === 'N3_SAMPLE_AUDIT' && !e.rework);
      const { from, to } = draft.transitions[index];
      const key = 'node_review';
      const role = { kind: 'role', id: 'warehouse_manager' } as const;
      for (const [node_key, kind] of [['node_fork', 'parallel_fork'], ['node_join', 'parallel_join'], ['node_a', 'task'], ['node_b', 'task'], [key, 'approval']] as const) {
        const automatic = kind.startsWith('parallel');
        draft.nodes.push({
          node_key, stage_code: node_key, title: node_key, kind,
          assignee_policy: kind === 'parallel_join' ? { kind: 'owner' } : role,
          allowed_actions: automatic ? [] : kind === 'approval' ? ['approve', 'reject'] : ['submit'],
          field_permissions: automatic ? {} : { name: 'readonly' },
          ...(!automatic && { form_version_id: form.id }),
        });
      }
      draft.transitions[index] = { from, to: 'node_fork' };
      for (const branch of ['node_a', 'node_b']) {
        draft.transitions.push({ from: 'node_fork', to: branch }, { from: branch, to: 'node_join' });
      }
      draft.transitions.push({ from: 'node_join', to: key }, { from: key, to }, { from: key, to: 'node_fork', rework: true });
      const task = draft.nodes.find((n) => n.node_key === key)!;
      await pool.query("INSERT INTO senche.biz_category(id,name) VALUES('test-cat','测试品类')");
      task.information_tab = 'qualification';
      task.category_forms = { 'test-cat': form.id };
      draft.transitions[index].label = '进入新增办理';
      draft.transitions.find((e) => e.from === 'N5_PRODUCT_MEETING')!.label = '评审结论';
      const next = graphObject.parse(draft);
      validateFlowTopology(next, forms);
      const saved = await run(
        'save',
        { id, expectedVersion: published.version, name: initial.name, draft: next },
        true,
      );
      assert.equal((await run('detail', { id })).hasDraftChanges, true);
      await run('publish', { id, draft: next, expectedVersion: saved.version }, true);
      assert.equal((await run('detail', { id })).draft.transitions[index].label, '进入新增办理');
      assert.equal((await run('detail', { id })).hasDraftChanges, false);
      const old = (
        await pool.query(
          "SELECT snapshot FROM senche.wf_instance i JOIN senche.wf_definition_version v ON v.id=i.definition_version_id WHERE i.id='inst'",
        )
      ).rows[0].snapshot;
      assert.deepEqual(old, originalSeed);
      async function reject(change: (d: typeof draft) => void) {
        const d = structuredClone(draft);
        change(d);
        await assert.rejects(
          pool.query(
            "INSERT INTO senche.wf_definition_version(id,definition_id,number,snapshot) VALUES('bad',$1,99,$2)",
            [id, d],
          ),
          /INVALID_ARGUMENT/,
        );
      }
      await reject(d => { Object.assign(d.nodes.find(n => n.node_key === key)!, { information_tab: 'unknown' }); });
      await reject(d => { d.nodes.find(n => n.node_key === key)!.allowed_actions = ['submit']; });
      await reject(d => { d.transitions.find(e => e.from === key && e.rework)!.to = 'N2_WAREHOUSE_IN'; });
      await reject((d) => d.transitions.push({ from: 'N2_WAREHOUSE_IN', to: 'END', label: '伪造路径' }));
      await reject((d) => d.transitions.push({ ...d.transitions[0], label: '重复路径' }));
      await reject((d) => { d.transitions[0].label = '过'.repeat(129); });
      await reject((d) => {
        d.nodes.find((n) => n.node_key === 'N8_CEO_APPROVE')!.assignee_policy.id = 'internal_buyer';
      });
      await reject((d) => {
        d.nodes.find((n) => n.node_key === key)!.category_forms = { 'test-cat': 'missing' };
      });
      await reject((d) => {
        d.nodes.find((n) => n.node_key === key)!.form_version_id = null;
      });
      await reject((d) => {
        d.nodes.find((n) => n.node_key === key)!.field_permissions = { order_decision: 'editable' };
      });
      await reject((d) => {
        d.transitions.find((e) => e.from === 'N2_WAREHOUSE_IN')!.to = 'N4_PRE_PRICING';
      });
    }),
);
