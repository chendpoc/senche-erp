import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext as Tx } from '../database.ts';
import { assertSampleAccess, conflict, type Actor } from '../rbac-access.ts';
import { evaluateCondition, fail, versionKey, type Values, type NodeConfig } from '../flow-fields.ts';
import { selectionDefinitionId, standardDefinitionId, standardJoinReady } from '../flow-preset.ts';
import { live, parse } from './policy.ts';
import { decodeFlowContexts, context, type Context, node } from './context.ts';
import { view } from './queries.ts';

export function outgoing(c: Context, n: NodeConfig, values: Values, rework = false) {
  const edges = c.instance.graph.transitions.filter(
    (e) => e.from === n.node_key && Boolean(e.rework) === rework,
  );
  const matched = edges.filter((e) => !e.fallback && (!e.when || evaluateCondition(e.when, values)));
  const selected = matched.length ? matched : edges.filter((e) => e.fallback);
  if (!selected.length || (n.kind !== 'parallel_fork' && selected.length !== 1))
    fail('TRANSITION_UNRESOLVED', '当前数据无法确定下一节点');
  return selected.map((e) => e.to);
}

async function assignment(tx: Tx, n: NodeConfig, c: Context) {
  const head = n.assignee_policy.kind === 'department_head' ? (
    await tx.query(
      'SELECT d.head_user_id FROM sys_dept d JOIN sys_user u ON u.dept_id=d.id WHERE u.id=$1 AND d.deleted_at IS NULL',
      [c.sample.owner_id],
    )
  ).rows[0]?.head_user_id : null;
  return resolveAssignment(n, c.values, c.sample.owner_id, head);
}

export function resolveAssignment(n: NodeConfig, values: Values, owner: string | null, head: string | null): [string | null, string | null][] {
  const policy = n.assignee_policy;
  if (policy.kind === 'role') {
    const roles = Object.keys(policy.routes ?? {});
    return (roles.length ? roles : [policy.id]).map((role) => [null, role ?? null]);
  }
  if (policy.kind === 'category_role')
    return [[null, policy.routes?.[String(values.category_family)] ?? policy.id ?? null]];
  if (policy.kind === 'user') return [[policy.id ?? null, null]];
  if (policy.kind === 'department_head') {
    if (!head) fail('ASSIGNEE_MISSING', '所属部门尚未指定负责人');
    return [[head, null]];
  }
  if (!owner) fail('ASSIGNEE_MISSING', '样品缺少负责人');
  return [[owner, null]];
}

export async function assignIntakeIdentifiers(tx: Tx, sampleId: string, categoryId: string) {
  const existing = await tx.query('SELECT id FROM biz_sample WHERE id=$1 FOR UPDATE', [sampleId]);
  if (!existing.rowCount) fail('SAMPLE_MISSING', '样品不存在', 404);
  if (!(await tx.query('SELECT code FROM wf_sample_intake_number WHERE sample_id=$1', [sampleId])).rowCount) {
    const category = await tx.query(
      'SELECT id FROM biz_category WHERE id=$1 AND deleted_at IS NULL FOR SHARE',
      [categoryId],
    );
    if (!category.rowCount) fail('CATEGORY_REQUIRED', '确认入库需要有效的样品品类');
    const prefixRow = await tx.query(
      `SELECT body FROM gateway_warehouse_fragment WHERE path='["state","numberPrefixes"]' AND entry='/sample'`,
    );
    const prefix = String(prefixRow.rows[0]?.body ?? 'SY');
    let assigned = false;
    while (!assigned) {
      const seq = (
        await tx.query(
          `INSERT INTO wf_category_number(category_id,last_number) VALUES ($1,1)
       ON CONFLICT(category_id) DO UPDATE SET last_number=wf_category_number.last_number+1 RETURNING category_number,last_number`,
          [categoryId],
        )
      ).rows[0];
      const code =
        prefix +
        '-C' +
        String(seq.category_number).padStart(4, '0') +
        '-' +
        String(seq.last_number).padStart(6, '0');
      const taken = await tx.query('SELECT id FROM biz_sample WHERE code=$1 AND id<>$2', [code, sampleId]);
      if (taken.rowCount) continue;
      await tx.query(
        'INSERT INTO wf_sample_intake_number(sample_id,category_id,sequence_number,code) VALUES ($1,$2,$3,$4)',
        [sampleId, categoryId, seq.last_number, code],
      );
      await tx.query('UPDATE biz_sample SET code=$2 WHERE id=$1', [sampleId, code]);
      assigned = true;
    }
  }
  const path = '["root","sampleQrTokens"]';
  await tx.query(
    `INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,'','{"kind":"map"}') ON CONFLICT DO NOTHING`,
    [path],
  );
  const token = await tx.query(
    `INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,$2,to_jsonb($3::text)) ON CONFLICT(path,entry) DO UPDATE SET body=gateway_warehouse_fragment.body RETURNING body`,
    [path, '/' + sampleId, randomBytes(16).toString('hex')],
  );
  await tx.query(
    "UPDATE biz_sample SET extra_data=jsonb_set(extra_data,'{qr_code}',to_jsonb($2::text)) WHERE id=$1",
    [sampleId, 'SENCHE:SQ1:' + token.rows[0].body],
  );
}

type ActivationEffect =
  | { kind: 'complete'; nodes: string[] }
  | { kind: 'intake'; categoryId: string }
  | { kind: 'task'; node: NodeConfig };

export function* advanceFlow(c: Context, keys: string[], values: Values): Generator<ActivationEffect> {
  const state = c.instance.state;
  const queue = [...keys];
  let count = 0;
  while (queue.length) {
    if (++count > 512) fail('INVALID_WORKFLOW', '流程自动推进次数异常');
    const n = node(c, queue.shift()!);
    if (n.kind === 'parallel_join') {
      const inbound = c.instance.graph.transitions
        .filter((e) => e.to === n.node_key && !e.rework)
        .map((e) => e.from);
      const ready =
        c.instance.definition_id === standardDefinitionId && n.node_key === 'SELECTED_JOIN'
          ? standardJoinReady(state.completedNodes, values)
          : inbound.every((k) => state.completedNodes.includes(k));
      if (!ready || state.completedNodes.includes(n.node_key)) continue;
      yield { kind: 'complete', nodes: inbound };
      state.activeNodes = state.activeNodes.filter((k) => !inbound.includes(k));
    }
    if (n.kind === 'end') {
      c.instance.current_node_key = n.node_key;
      c.instance.status = 'completed';
      state.completedNodes.push(n.node_key);
      continue;
    }
    if (c.instance.definition_id === selectionDefinitionId && n.kind === 'start' && !state.completedNodes.length) {
      state.completedNodes.push(n.node_key);
      queue.push(...outgoing(c,n,values));
      continue;
    }
    if (n.allowed_actions.length) {
      if (c.instance.definition_id === standardDefinitionId && n.node_key === 'N2_WAREHOUSE_IN')
        yield { kind: 'intake', categoryId: String(values.category_id ?? c.sample.category_id ?? '') };
      if (state.activeNodes.includes(n.node_key)) continue;
      yield { kind: 'task', node: n };
      state.activeNodes.push(n.node_key);
    } else {
      if (!state.completedNodes.includes(n.node_key)) state.completedNodes.push(n.node_key);
      queue.push(...outgoing(c, n, values));
    }
  }
  c.instance.current_node_key = state.activeNodes[0] ?? c.instance.current_node_key;
}

export async function activate(tx: Tx, c: Context, keys: string[], values: Values, rework = false) {
  for (const effect of advanceFlow(c, keys, values)) {
    if (effect.kind === 'complete') {
      await tx.query(
        "UPDATE wf_task SET status='completed',updated_at=now(),version=version+1 WHERE instance_id=$1 AND node_id=ANY($2::text[]) AND status IN " + live,
        [c.instance.id, effect.nodes],
      );
    } else if (effect.kind === 'intake') {
      await assignIntakeIdentifiers(tx, c.sample.id, effect.categoryId);
    } else {
      const assignments = await assignment(tx, effect.node, c);
      for (const [user, role] of assignments) {
        await tx.query(
          'INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status) VALUES($1,$2,$3,$4,$5,$6)',
          [randomUUID(), c.instance.id, effect.node.node_key, user, role, rework ? 'needs_rework' : 'active'],
        );
      }
    }
  }
  await tx.query(
    'UPDATE wf_instance SET current_node_key=$2,state=$3,status=$4,updated_at=now(),version=version+1 WHERE id=$1',
    [c.instance.id, c.instance.current_node_key, JSON.stringify(c.instance.state), c.instance.status],
  );
}

// PostgREST commits a closed set of first-activation effects in one SQL statement.
export function planInitialFlow(data: Parameters<typeof decodeFlowContexts>[0], head: string | null) {
  const [c] = decodeFlowContexts(data);
  const start = c.instance.graph.nodes.find(n => n.kind === 'start')!;
  const tasks: {node: string; user?: string | null; role?: string | null; status: string}[] = [];
  let intakeCategory: string | undefined;
  for (const effect of advanceFlow(c, [start.node_key], c.values)) {
    if (effect.kind === 'task') {
      const assignments = resolveAssignment(effect.node, c.values, c.sample.owner_id, head);
      for (const [user, role] of assignments)
        tasks.push({ node: effect.node.node_key, user, role, status: 'active' });
    } else if (effect.kind === 'complete') {
      for (const task of tasks) if (effect.nodes.includes(task.node)) task.status = 'completed';
    } else intakeCategory = effect.categoryId;
  }
  return { version: c.instance.version_id, node: c.instance.current_node_key,
    stage: node(c, c.instance.current_node_key).stage_code, status: c.instance.status,
    state: c.instance.state, tasks, intakeCategory };
}

export async function startFlowInstance(tx: Tx, actor: Actor, input: unknown, creating = false) {
  const p = parse(
    z.object({
      sampleId: versionKey,
      definitionId: versionKey,
      versionId: versionKey.optional(),
    }),
    input,
  );
  await assertSampleAccess(
    tx,
    actor,
    creating ? 'sample:record:create' : 'workflow:node:submit',
    p.sampleId,
    'update',
  );
  const def = (
    await tx.query(
      "SELECT active_version_id FROM wf_definition WHERE id=$1 AND state='active' AND deleted_at IS NULL FOR SHARE",
      [p.definitionId],
    )
  ).rows[0];
  if (!def || (p.versionId && def.active_version_id !== p.versionId))
    fail('DEFINITION_INACTIVE', '该流程版本未生效', 409);
  const result = await tx.query(
    `INSERT INTO wf_instance(id,sample_id,definition_version_id,configured_flow,status,state) VALUES($1,$2,$3,true,'active','{"activeNodes":[],"completedNodes":[]}') ON CONFLICT DO NOTHING`,
    [randomUUID(), p.sampleId, def.active_version_id],
  );
  if (!result.rowCount) conflict();
  const c = (await context(tx, p.sampleId))!,
    start = c.instance.graph.nodes.find((n) => n.kind === 'start')!;
  await activate(tx, c, [start.node_key], c.values);
  await tx.query(
    'UPDATE biz_sample SET warehouse_status=status,status=$2,version=version+1,updated_at=now() WHERE id=$1',
    [p.sampleId, node(c, c.instance.current_node_key).stage_code],
  );
  if (creating) return null;
  return view(tx, (await context(tx, p.sampleId))!, actor);
}
