import { assertVersionMatch, pageWindow } from './db/query.ts';
import { uploadFormAttachment } from './flow-attachment.ts';
import { isDeepStrictEqual } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext as Tx } from './database.ts';
import {
  assertSampleAccess,
  accessibleSampleIds,
  loadAccess,
  denied,
  conflict,
  type Actor,
} from './rbac-access.ts';
import {
  computeFieldPatches,
  evaluateCondition,
  evaluateFieldPermissions,
  fail,
  projectFields,
  readFieldValues,
  validateFlowReferences,
  versionKey,
  type Values,
  type NodeConfig,
  type ActionType,
  type FlowDefinition,
  type FormSchema,
  type FieldDiff,
} from './flow-fields.ts';
import {
  standardDefinitionId,
  standardJoinReady,
  standardPricing,
  pricingCategoryRouter,
} from './flow-preset.ts';

const live = "('active','ready','needs_rework')";
const operation = z.object({
  sampleId: versionKey,
  nodeKey: versionKey,
  actionType: z.enum(['submit', 'approve', 'reject', 'supplement', 'update']),
  expectedVersion: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()).default({}),
  comment: z.string().trim().max(1000).optional(),
});
const permission: Record<ActionType, string> = {
  submit: 'workflow:node:submit',
  approve: 'workflow:node:approve',
  reject: 'workflow:node:approve',
  update: 'sample:record:update',
  supplement: 'sample:record:supplement',
};
type FlowSample = Values & {
  id: string;
  version: number;
  status: string;
  owner_id: string | null;
  category_id: string | null;
  extra_data: Values & { typeId?: string; parcelId?: string };
};
type State = { activeNodes: string[]; completedNodes: string[] };
type Instance = {
  id: string;
  definition_id: string;
  graph: FlowDefinition;
  state: State;
  current_node_key: string;
  status: string;
};
type Task = {
  id: string;
  node_id: string;
  assignee_user_id: string | null;
  assignee_role_id: string | null;
  status: string;
};
const emptyForm: FormSchema = { fields: [] };
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) fail('INVALID_ARGUMENT', '请求参数无效', 400);
  return r.data;
}
const ownerTask = (t: Task, actor: Actor, roles: string[]) =>
  t.assignee_user_id === actor.userId || Boolean(t.assignee_role_id && roles.includes(t.assignee_role_id));
async function contexts(tx: Tx, ids: string[]) {
  const instances = (
    await tx.query<Omit<Instance, 'graph' | 'definition_id'> & { sample_id: string; version_id: string }>(
      'SELECT id,sample_id,state,current_node_key,status,definition_version_id AS version_id FROM wf_instance WHERE configured_flow AND deleted_at IS NULL AND sample_id=ANY($1::text[])',
      [ids],
    )
  ).rows;
  if (!instances.length) return [];
  const versions = (
    await tx.query<{ id: string; definition_id: string; graph: FlowDefinition }>(
      'SELECT id,definition_id,snapshot AS graph FROM wf_definition_version WHERE id=ANY($1::text[])',
      [[...new Set(instances.map((i) => i.version_id))]],
    )
  ).rows;
  const forms = (
    await tx.query<{ id: string; snapshot: FormSchema }>(
      'SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[])',
      [[...new Set(versions.flatMap((v) => v.graph.nodes.map((n) => n.form_version_id).filter(Boolean)))]],
    )
  ).rows;
  const samples = (
    await tx.query<FlowSample>(
      'SELECT s.*,u.name AS owner_name,u.phone_masked AS buyer_phone FROM biz_sample s LEFT JOIN sys_user u ON u.id=s.owner_id WHERE s.id=ANY($1::text[])',
      [instances.map((i) => i.sample_id)],
    )
  ).rows;
  const tasks = (
    await tx.query<Task & { instance_id: string }>(
      'SELECT id,instance_id,node_id,status,assignee_user_id,assignee_role_id FROM wf_task WHERE instance_id=ANY($1::text[]) AND deleted_at IS NULL AND status IN ' +
        live +
        ' ORDER BY node_id',
      [instances.map((i) => i.id)],
    )
  ).rows;
  const categoryPaths = new Map<string, string[]>();
  if (versions.some((v) => v.definition_id === standardDefinitionId)) {
    const names = await tx.query(
      `WITH RECURSIVE ancestors(root,id,parent_id,name) AS (SELECT id,id,parent_id,name FROM biz_category WHERE id=ANY($1::text[]) UNION SELECT a.root,c.id,c.parent_id,c.name FROM biz_category c JOIN ancestors a ON a.parent_id=c.id) SELECT root,array_agg(name) AS path FROM ancestors GROUP BY root`,
      [[...new Set(samples.map((s) => s.category_id).filter(Boolean))]],
    );
    for (const r of names.rows) categoryPaths.set(r.root, r.path);
  }
  return decodeFlowContexts({instances,versions,forms,samples,tasks,categoryPaths:[...categoryPaths]});
}

export function decodeFlowContexts(data: {
  instances: (Omit<Instance,'graph'|'definition_id'> & {sample_id:string;version_id:string})[];
  versions: {id:string;definition_id:string;graph:FlowDefinition}[];
  forms: {id:string;snapshot:FormSchema}[];
  samples: FlowSample[];
  tasks: (Task & {instance_id:string})[];
  categoryPaths: [string,string[]][];
}) {
  const {instances,versions,forms,samples,tasks}=data;
  const categoryPaths=new Map(data.categoryPaths);
  const bindings = new Map(
    versions.map((v) => [
      v.id,
      {
        ...v,
        nodes: new Map(v.graph.nodes.map((n) => [n.node_key, n])),
        forms: new Map(
          forms
            .filter((f) => v.graph.nodes.some((n) => n.form_version_id === f.id))
            .map((f) => [f.id, f.snapshot]),
        ),
      },
    ]),
  );
  const byId = new Map(samples.map((s) => [s.id, s]));
  const byInstance = new Map<string, Task[]>();
  for (const task of tasks) {
    const list = byInstance.get(task.instance_id) ?? [];
    list.push(task);
    byInstance.set(task.instance_id, list);
  }
  return instances.map((i) => {
    const binding = bindings.get(i.version_id)!,
      sample = byId.get(i.sample_id)!;
    const values = readFieldValues([...binding.forms.values()], sample);
    if (binding.definition_id === standardDefinitionId)
      Object.assign(values, {
        owner_id: sample.owner_id,
        owner_name: sample.owner_name,
        buyer_phone: sample.buyer_phone,
        sample_code: sample.code,
        category_family:
          pricingCategoryRouter(sample.category_id, categoryPaths.get(sample.category_id ?? '') ?? []) ===
          'pricing_food'
            ? 'food'
            : 'nonfood',
      });
    return {
      instance: { ...i, graph: binding.graph, definition_id: binding.definition_id },
      nodes: binding.nodes,
      forms: binding.forms,
      sample,
      values,
      tasks: byInstance.get(i.id) ?? [],
    };
  });
}
async function context(tx: Tx, id: string) {
  return (await contexts(tx, [id]))[0] ?? null;
}
type Context = Awaited<ReturnType<typeof contexts>>[number];
function form(c: Context, n: NodeConfig) {
  return n.form_version_id
    ? (c.forms.get(n.form_version_id) ?? fail('FORM_VERSION_MISSING', '流程表单版本缺失'))
    : emptyForm;
}
function node(c: Context, k: string) {
  return c.nodes.get(k) ?? fail('NODE_UNKNOWN', '流程节点无效');
}
function selectNode(c: Context, actor: Actor, roles: string[], key?: string) {
  const assigned = c.tasks.filter((t) => ownerTask(t, actor, roles));
  if (key) {
    if (assigned.length ? !assigned.some((t) => t.node_id === key) : key !== c.instance.current_node_key)
      denied();
    return node(c, key);
  }
  const blind = assigned.find((t) => ['N6B_PRICING_BOM', 'N6C_QC_AUDIT'].includes(t.node_id));
  return node(c, blind?.node_id ?? assigned[0]?.node_id ?? c.instance.current_node_key);
}
async function view(tx: Tx, c: Context, actor: Actor, key?: string) {
  const access = await loadAccess(tx, actor.userId, actor.clientScope),
    n = selectNode(c, actor, access.roleIds, key);
  const fields = projectFields(
    n,
    form(c, n),
    computeFieldPatches([...c.forms.values()], c.values).values,
    access.roleIds,
  );
  const visible = new Set(fields.map((f) => f.field_key));
  const history = await tx.query(
    'SELECT s.id,s.action_type,s.source_client,s.created_at,s.field_diffs,s.comment,t.node_id FROM wf_form_submission s JOIN wf_task t ON s.task_id=t.id WHERE t.instance_id=$1 ORDER BY s.sample_version,s.id',
    [c.instance.id],
  );
  const assigned = c.tasks.find((t) => t.node_id === n.node_key && ownerTask(t, actor, access.roleIds));
  const blind = ['N6B_PRICING_BOM', 'N6C_QC_AUDIT'].includes(n.node_key);
  return {
    sampleId: c.sample.id,
    instanceId: c.instance.id,
    expectedVersion: c.sample.version,
    currentNodeKey: c.instance.current_node_key,
    nodeKey: n.node_key,
    title: n.title,
    status: c.instance.status,
    activeNodes: c.tasks.map((t) => ({
      nodeKey: t.node_id,
      title: node(c, t.node_id).title,
      status: t.status,
    })),
    fields,
    allowedActions: assigned
      ? n.allowed_actions.filter((a) => access.permissions.includes(permission[a]))
      : [],
    history: history.rows.map((r) => ({
      id: r.id,
      nodeKey: r.node_id,
      actionType: r.action_type,
      sourceClient: r.source_client,
      at: r.created_at,
      comment: blind ? null : r.comment,
      field_diffs: (r.field_diffs as FieldDiff[]).filter((d) => visible.has(d.field_key)),
    })),
  };
}
function outgoing(c: Context, n: NodeConfig, values: Values, rework = false) {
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
function resolveAssignment(n: NodeConfig, values: Values, owner: string | null, head: string | null) {
  const policy = n.assignee_policy;
  if (policy.kind === 'role') return [null, policy.id];
  if (policy.kind === 'category_role') return [null, policy.routes?.[String(values.category_family)] ?? policy.id];
  if (policy.kind === 'user') return [policy.id, null];
  if (policy.kind === 'department_head') {
    if (!head) fail('ASSIGNEE_MISSING', '所属部门尚未指定负责人');
    return [head, null];
  }
  if (!owner) fail('ASSIGNEE_MISSING', '样品缺少负责人');
  return [owner, null];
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
function* advanceFlow(c: Context, keys: string[], values: Values): Generator<ActivationEffect> {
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
async function activate(tx: Tx, c: Context, keys: string[], values: Values, rework = false) {
  for (const effect of advanceFlow(c, keys, values)) {
    if (effect.kind === 'complete') {
      await tx.query(
        "UPDATE wf_task SET status='completed',updated_at=now(),version=version+1 WHERE instance_id=$1 AND node_id=ANY($2::text[]) AND status IN " + live,
        [c.instance.id, effect.nodes],
      );
    } else if (effect.kind === 'intake') {
      await assignIntakeIdentifiers(tx, c.sample.id, effect.categoryId);
    } else {
      const [user, role] = await assignment(tx, effect.node, c);
      await tx.query(
        'INSERT INTO wf_task(id,instance_id,node_id,assignee_user_id,assignee_role_id,status) VALUES($1,$2,$3,$4,$5,$6)',
        [randomUUID(), c.instance.id, effect.node.node_key, user, role, rework ? 'needs_rework' : 'active'],
      );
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
      const [user, role] = resolveAssignment(effect.node, c.values, c.sample.owner_id, head);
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
async function prepare(
  tx: Tx,
  actor: Actor,
  input: unknown,
  write: boolean,
  partial = false,
  excelSupplement = false,
) {
  const p = parse(operation, input);
  await assertSampleAccess(tx, actor, permission[p.actionType], p.sampleId, write ? 'update' : 'share');
  const c = await context(tx, p.sampleId);
  if (!c) fail('INSTANCE_MISSING', '流程实例不存在', 404);
  assertVersionMatch(c.sample.version, p.expectedVersion, conflict);
  const access = await loadAccess(tx, actor.userId, actor.clientScope);
  const task = c.tasks.find((t) => t.node_id === p.nodeKey && ownerTask(t, actor, access.roleIds));
  if (!task) denied();
  const n = selectNode(c, actor, access.roleIds, p.nodeKey),
    f = form(c, n);
  if (p.actionType === 'reject' && !p.comment) fail('COMMENT_REQUIRED', '退回必须填写原因');
  const evaluated = evaluateFieldPermissions(n, f, c.values, p.payload, p.actionType, access.roleIds, {
    partial,
    excelSupplement,
  });
  await validateFlowReferences(tx, f, p.payload);
  for (const field of f.fields.filter(
    (f) =>
      ['image', 'file'].includes(f.type) && evaluated.field_diffs.some((d) => d.field_key === f.field_key),
  )) {
    const raw = p.payload[field.field_key],
      ids = Array.isArray(raw) ? raw : raw ? [raw] : [];
    const known = await tx.query(
      'SELECT file_id FROM wf_field_attachment WHERE sample_id=$1 AND node_key=$2 AND field_key=$3 AND file_id=ANY($4::text[])',
      [p.sampleId, p.nodeKey, field.field_key, ids],
    );
    if (known.rowCount !== new Set(ids).size) fail('FILE_FORBIDDEN', '附件不属于此样品字段', 403);
  }
  const computed = computeFieldPatches([...c.forms.values()], evaluated.values);
  const values = computed.values,
    extra = { ...evaluated.extraDataPatch, ...computed.extraDataPatch },
    diffs = [...evaluated.field_diffs, ...computed.field_diffs];
  if (c.instance.definition_id === standardDefinitionId) {
    const price = standardPricing(values);
    if (values.final_price !== price.final_price) {
      diffs.push({
        field_key: 'final_price',
        old_value: values.final_price ?? null,
        new_value: price.final_price,
      });
      extra.final_price = price.final_price;
      values.final_price = price.final_price;
    }
  }
  const advance =
    ['submit', 'approve', 'reject'].includes(p.actionType) ||
    (p.actionType === 'supplement' && n.auto_advance_when_complete && evaluated.complete);
  const next = !partial && advance ? outgoing(c, n, values, p.actionType === 'reject') : [];
  return {
    p,
    c,
    n,
    task,
    complete: evaluated.complete,
    values,
    extra,
    diffs,
    columns: {
      ...evaluated.sampleColumnUpdates,
      ...computed.sampleColumnUpdates,
    },
    next,
  };
}
export async function previewFlowAction(tx: Tx, actor: Actor, input: unknown) {
  const { p, diffs, next } = await prepare(tx, actor, input, false);
  return {
    sampleId: p.sampleId,
    expectedVersion: p.expectedVersion,
    field_diffs: diffs,
    nextNodes: next,
  };
}
export async function executeFlowAction(
  tx: Tx,
  actor: Actor,
  input: unknown,
  sourceClient: Actor['clientScope'] | 'excel_import' = actor.clientScope,
  bom?: 'food' | 'nonfood',
) {
  const { p, c, n, task, complete, values, extra, diffs, columns, next } = await prepare(
    tx,
    actor,
    input,
    true,
    false,
    sourceClient === 'excel_import',
  );
  if (bom) {
    if (
      sourceClient !== 'excel_import' ||
      c.instance.definition_id !== standardDefinitionId ||
      values.category_family !== bom
    )
      denied();
    const side =
      n.node_key === 'N6A_BUYER_DETAIL' ? 'buyer' : n.node_key === 'N6B_PRICING_BOM' ? 'pricing' : denied();
    const raw = JSON.parse(String(values[side + '_bom_lines'] ?? '{}'));
    const { recomputeBom } = await import('./excel-layout.ts');
    const { cells, price, manufacturingQuote } = recomputeBom(bom, side, raw);
    const quote = side === 'buyer' ? 'buyer_bom_quote' : 'pricing_guidance_price';
    if (values[quote] !== manufacturingQuote) fail('BOM_PRICE_MISMATCH', '成本计算结果不一致', 409);
    const field = side + '_bom_totals',
      summary = {
        template: bom,
        calculated_cells: cells,
        supply_price: price,
        manufacturing_quote: manufacturingQuote,
      };
    const previous = c.sample.extra_data[field] ?? null;
    if (!isDeepStrictEqual(previous, summary)) {
      extra[field] = summary;
      diffs.push({ field_key: field, old_value: previous, new_value: summary });
    }
  }
  const state = c.instance.state;
  if (next.length) {
    if (p.actionType === 'reject') {
      const affected = new Set<string>(),
        pending = [...next];
      while (pending.length) {
        const current = pending.pop()!;
        if (affected.has(current)) continue;
        affected.add(current);
        pending.push(
          ...c.instance.graph.transitions.filter((e) => !e.rework && e.from === current).map((e) => e.to),
        );
      }
      await tx.query(
        "UPDATE wf_task SET status='returned',updated_at=now(),version=version+1 WHERE instance_id=$1 AND node_id=ANY($2::text[]) AND status IN " +
          live,
        [c.instance.id, [...affected]],
      );
      state.activeNodes = state.activeNodes.filter((k) => !affected.has(k));
      state.completedNodes = state.completedNodes.filter((k) => !affected.has(k));
    } else {
      if (!state.completedNodes.includes(n.node_key)) state.completedNodes.push(n.node_key);
      const parallel = next.some((k) => node(c, k).kind === 'parallel_join');
      await tx.query('UPDATE wf_task SET status=$2,updated_at=now(),version=version+1 WHERE id=$1', [
        task.id,
        parallel ? 'ready' : 'completed',
      ]);
      if (!parallel) state.activeNodes = state.activeNodes.filter((k) => k !== n.node_key);
    }
    await activate(tx, c, next, values, p.actionType === 'reject');
  } else if (task.status === 'ready' && !complete) {
    state.completedNodes = state.completedNodes.filter((key) => key !== n.node_key);
    await tx.query("UPDATE wf_task SET status='active',updated_at=now(),version=version+1 WHERE id=$1", [task.id]);
    await activate(tx, c, [], values);
  } else if (
    task.status === 'ready' &&
    c.instance.definition_id === standardDefinitionId &&
    state.activeNodes.some((k) => k.startsWith('N6'))
  ) {
    await activate(tx, c, ['SELECTED_JOIN'], values);
  }
  const binds: unknown[] = [
    p.sampleId,
    p.expectedVersion,
    node(c, c.instance.current_node_key).stage_code,
    JSON.stringify(extra),
  ];
  const sets = ['status=$3', 'extra_data=extra_data || $4::jsonb', 'version=version+1', 'updated_at=now()'];
  for (const [col, value] of Object.entries(columns)) {
    if (!['name', 'category_id', 'supplier', 'brand', 'delivery_mode'].includes(col))
      fail('FIELD_READONLY', '字段只读', 403);
    binds.push(value);
    sets.push(col + '=$' + binds.length);
  }
  if (
    !(await tx.query('UPDATE biz_sample SET ' + sets.join(',') + ' WHERE id=$1 AND version=$2', binds))
      .rowCount
  )
    conflict();
  await tx.query(
    'INSERT INTO wf_form_submission(id,task_id,form_version_id,actor_id,values_json,field_diffs,action_type,comment,source_client,sample_version) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
    [
      randomUUID(),
      task.id,
      n.form_version_id ?? null,
      actor.userId,
      JSON.stringify(p.payload),
      JSON.stringify(diffs),
      p.actionType,
      p.comment ?? null,
      sourceClient,
      p.expectedVersion + 1,
    ],
  );
  // Scope may end with assignment. Return an acknowledgement only if the actor lost read access.
  const ids = await accessibleSampleIds(tx, actor, 'sample:list:view');
  if (!ids.includes(p.sampleId))
    return {
      sampleId: p.sampleId,
      expectedVersion: p.expectedVersion + 1,
      status: 'submitted',
      fields: [],
      allowedActions: [],
      activeNodes: [],
      history: [],
    };
  return view(tx, (await context(tx, p.sampleId))!, actor);
}
async function previewFields(tx: Tx, actor: Actor, input: unknown) {
  const p = parse(
    operation.omit({ actionType: true }).extend({ actionType: operation.shape.actionType.optional() }),
    input,
  );
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) denied();
  const access = await loadAccess(tx, actor.userId, actor.clientScope),
    n = selectNode(c, actor, access.roleIds, p.nodeKey);
  const actions = p.actionType
    ? [p.actionType]
    : n.allowed_actions.filter((a) => a !== 'reject' && access.permissions.includes(permission[a]));
  let error: unknown;
  for (const actionType of actions) {
    try {
      const { values } = await prepare(tx, actor, { ...p, actionType }, false, true);
      return { fields: projectFields(n, form(c, n), values, access.roleIds) };
    } catch (e) {
      if (!(e instanceof Error) || !('status' in e) || e.status === 409) throw e;
      error ??= e;
    }
  }
  if (error) throw error;
  denied();
}
type Upload = (path: string, data: Buffer) => Promise<string>;
async function attach(tx: Tx, actor: Actor, input: unknown, upload?: Upload) {
  const p = parse(
    z.object({
      sampleId: versionKey,
      nodeKey: versionKey,
      fieldKey: versionKey,
      payload: z.record(z.string(), z.unknown()).optional(),
      expectedVersion: z.number().int().positive().optional(),
      fileName: z.string().regex(/^[^/\\\x00-\x1f]{1,160}$/),
      contentBase64: z
        .string()
        .min(4)
        .max(2796204)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    }),
    input,
  );
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) denied();
  const { roleIds, permissions } = await loadAccess(tx, actor.userId, actor.clientScope);
  const n = selectNode(c, actor, roleIds, p.nodeKey);
  const task = c.tasks.find((t) => t.node_id === n.node_key && ownerTask(t, actor, roleIds));
  const visible = p.payload
    ? (
        await previewFields(tx, actor, {
          sampleId: p.sampleId,
          nodeKey: p.nodeKey,
          expectedVersion: p.expectedVersion,
          payload: p.payload,
        })
      ).fields
    : projectFields(n, form(c, n), c.values, roleIds);
  const field = visible.find((f) => f.field_key === p.fieldKey);
  if (!task || !field || !['image', 'file'].includes(field.type) || field.permission === 'readonly') denied();
  if (
    ['supplement_only', 'fill_once'].includes(field.permission) &&
    field.value != null &&
    field.value !== ''
  )
    denied();
  const allowed = n.allowed_actions.filter(
    (a) =>
      permissions.includes(permission[a]) &&
      a !== 'reject' &&
      (a === 'approve' ||
        a === 'submit' ||
        (a === 'supplement' && field.permission === 'supplement_only') ||
        (a === 'update' && field.permission === 'editable')),
  );
  if (!allowed.length) denied();
  await assertSampleAccess(tx, actor, permission[allowed[0]], p.sampleId);
  const { fileId, byteSize } = await uploadFormAttachment(
    field.type,
    p.fileName,
    p.contentBase64,
    'workflow',
    upload,
  );
  await tx.query(
    'INSERT INTO wf_field_attachment(file_id,sample_id,node_key,field_key,actor_id,byte_size) VALUES($1,$2,$3,$4,$5,$6)',
    [fileId, p.sampleId, p.nodeKey, p.fieldKey, actor.userId, byteSize],
  );
  return { fileId };
}
async function listTasks(tx: Tx, actor: Actor, input: unknown) {
  const p = parse(
    z.object({
      bucket: z.enum(['supplement', 'submit', 'approve', 'rework']).optional(),
      page: z.number().int().positive().max(1000000).default(1),
      pageSize: z.number().int().min(1).max(100).default(30),
    }),
    input,
  );
  const { permissions, roleIds } = await loadAccess(tx, actor.userId, actor.clientScope);
  const ids = await accessibleSampleIds(tx, actor, 'sample:list:view');
  const actionIds = async (code: string) =>
    permissions.includes(code) ? await accessibleSampleIds(tx, actor, code) : [];
  const q = await tx.query(
    `WITH actionable AS (
    SELECT t.id,i.sample_id,t.node_id,n->>'title' AS title,t.status,s.version,t.created_at,
      n->'allowed_actions' ? 'approve' AND s.id=ANY($4::text[]) AS approve,
      n->'allowed_actions' ? 'submit' AND s.id=ANY($5::text[]) AS submit,
      n->'allowed_actions' ? 'supplement' AND s.id=ANY($6::text[]) AS supplement,
      n->'allowed_actions' ? 'update' AND s.id=ANY($7::text[]) AS can_update
    FROM wf_task t JOIN wf_instance i ON i.id=t.instance_id JOIN wf_definition_version v ON v.id=i.definition_version_id JOIN biz_sample s ON s.id=i.sample_id
    CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') AS n
    WHERE i.configured_flow AND i.status='active' AND i.deleted_at IS NULL AND t.deleted_at IS NULL AND t.status IN ` +
      live +
      `
    AND i.sample_id=ANY($1::text[]) AND (t.assignee_user_id=$2 OR t.assignee_role_id=ANY($3::text[])) AND n->>'node_key'=t.node_id
  ), filtered AS (
    SELECT *,CASE WHEN status='needs_rework' THEN 'rework'
      WHEN $8='supplement' AND supplement THEN 'supplement' WHEN approve THEN 'approve'
      WHEN submit THEN 'submit' WHEN supplement OR can_update THEN 'supplement' END AS bucket
    FROM actionable WHERE approve OR submit OR supplement OR can_update
  ) SELECT * FROM filtered WHERE $8::text IS NULL OR bucket=$8 ORDER BY created_at,id LIMIT $9 OFFSET $10`,
    [
      ids,
      actor.userId,
      roleIds,
      await actionIds(permission.approve),
      await actionIds(permission.submit),
      await actionIds(permission.supplement),
      await actionIds(permission.update),
      p.bucket ?? null,
      ...pageWindow(p.page, p.pageSize),
    ],
  );
  return {
    ...p,
    hasMore: q.rows.length > p.pageSize,
    rows: q.rows.slice(0, p.pageSize).map((r) => ({
      id: r.id,
      sampleId: r.sample_id,
      nodeKey: r.node_id,
      title: r.title,
      status: r.status,
      bucket: r.bucket,
      expectedVersion: r.version,
    })),
  };
}
export async function dispatchFlowRuntime(
  tx: Tx,
  actor: Actor,
  action: string,
  input: unknown,
  upload?: Upload,
) {
  if (action === 'workflow.previewFields') return previewFields(tx, actor, input);
  if (action === 'workflow.startInstance') return startFlowInstance(tx, actor, input);
  if (action === 'workflow.executeAction') return executeFlowAction(tx, actor, input);
  if (action === 'workflow.uploadAttachment') return attach(tx, actor, input, upload);
  if (action === 'workflow.listTasks') return listTasks(tx, actor, input);
  const p = parse(z.object({ sampleId: versionKey, nodeKey: versionKey.optional() }), input);
  await assertSampleAccess(tx, actor, 'sample:list:view', p.sampleId);
  const c = await context(tx, p.sampleId);
  if (!c) return action === 'workflow.history' ? [] : null;
  const result = await view(tx, c, actor, p.nodeKey);
  return action === 'workflow.history' ? result.history : result;
}

// Legacy warehouse readers and export jobs must see the same form projection as the workflow page.
export async function legacyFlowProjection(tx: Tx, actor: Actor, roles: string[], sampleIds: string[]) {
  return projectLegacyContexts(await contexts(tx,sampleIds),actor,roles,sampleIds);
}

export function projectLegacyContexts(managed:Context[],actor:Actor,roles:string[],sampleIds:string[]) {
  const projections = new Map<string, Values>();
  const privateTypes = new Set<string>(),
    privateParcels = new Set<string>();
  for (const c of managed) {
    const n = selectNode(c, actor, roles),
      f = form(c, n);
    if (c.sample.extra_data.typeId) privateTypes.add(c.sample.extra_data.typeId);
    if (c.sample.extra_data.parcelId) privateParcels.add(c.sample.extra_data.parcelId);
    const keys = new Map(f.fields.map((f) => [f.field_key, f.storage_target.split(':')[1]]));
    const record: Values = {
      id: c.sample.id,
      status: c.sample.status,
      workflowManaged: true,
      images: [],
      units: [],
      exceptions: [],
      receipts: [],
      arrivalSummary: {},
      category: [],
    };
    for (const field of projectFields(
      n,
      f,
      computeFieldPatches([...c.forms.values()], c.values).values,
      roles,
    )) {
      const target = keys.get(field.field_key)!;
      const legacy: Record<string, string> = {
        category_id: 'categoryId',
        owner_id: 'ownerId',
        delivery_mode: 'deliveryMode',
      };
      record[legacy[target] ?? target] = field.value;
    }
    projections.set(c.sample.id, record);
  }
  return (out: Values, kind: string) => {
    if (!projections.size || !out) return out;
    if (kind === 'resolveCode' && projections.has(String(out.sampleId)))
      fail('QR_POLICY_REQUIRED', '请扫描样品二维码', 403);
    if (out.sample && typeof out.sample === 'object') {
      const id = (out.sample as Values).id ?? (sampleIds.length === 1 ? sampleIds[0] : null);
      const projected = projections.get(String(id));
      if (projected)
        return {
          ...out,
          sample: projected,
          units: [],
          receipts: [],
          exceptions: [],
          logs: [],
        };
    }
    if (!Array.isArray(out.samples)) return out;
    const clean = (rows: Values[]) => rows.map((r) => projections.get(String(r.id)) ?? r);
    const result: Values = { ...out, samples: clean(out.samples) };
    if (Array.isArray(out.archivedSamples)) result.archivedSamples = clean(out.archivedSamples);
    // Unstructured ancillary records may include names, phones or values from a hidden field.
    for (const k of ['logs', 'tasks', 'unclaimedExceptions'])
      if (Array.isArray(result[k]))
        result[k] = result[k].filter((r) => !projections.has(r.sampleId) && !privateParcels.has(r.parcelId));
    if (Array.isArray(result.types)) result.types = result.types.filter((t) => !privateTypes.has(t.id));
    if (Array.isArray(result.parcels))
      result.parcels = result.parcels.filter((p) => !privateParcels.has(p.id));
    if (Array.isArray(result.batchGroups))
      result.batchGroups = result.batchGroups.filter((g) => !privateTypes.has(g.typeId));
    if (
      Array.isArray(out.users) &&
      ((!roles.includes('super_admin') && !roles.includes('warehouse_manager')) ||
        managed.some((c) =>
          ['N6B_PRICING_BOM', 'N6C_QC_AUDIT'].includes(selectNode(c, actor, roles).node_key),
        ))
    )
      result.users = out.users.filter((u) => u.id === actor.userId);
    return result;
  };
}
