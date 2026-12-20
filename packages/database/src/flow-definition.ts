import { isBlindReviewNode } from './projection/blind-review.ts';
import { assertVersionMatch, pageWindow, paginate } from './db/query.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';
import { requirePermissions } from './rbac-access.ts';
import type { Actor } from './rbac-access.ts';
import {
  blindField,
  fail,
  formObject,
  formVersionIds,
  graphObject,
  nodeObject,
  parseForm,
  systemField,
  versionKey,
} from './flow-fields.ts';
import type { Condition, Field, FormSchema, FlowDefinition } from './flow-fields.ts';

const label = z.string().trim().min(1).max(128),
  revision = z.number().int().nonnegative();
const draftFlow = graphObject.extend({ nodes: z.array(nodeObject).max(128) });
const draftForm = formObject.extend({ fields: z.array(formObject.shape.fields.element).max(256) });
const byId = { form: 'formId', workflow: 'definitionId' } as const;
const config = {
  form: { root: 'wf_form_schema', versions: 'wf_form_version', parent: 'schema_id', marker: 'fields' },
  workflow: {
    root: 'wf_definition',
    versions: 'wf_definition_version',
    parent: 'definition_id',
    marker: 'nodes',
  },
} as const;
type Domain = keyof typeof config;
type Root = {
  id: string;
  name: string;
  state: string;
  active_version_id: string | null;
  version: number;
  draft: unknown;
};
const attrs = 'id,name,state,active_version_id,version,draft';
function parse<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const result = schema.safeParse(input);
  if (!result.success) return fail('INVALID_DEFINITION_INPUT', '定义请求字段无效', 400);
  return result.data;
}
function referenced(c: Condition, fields: Map<string, Field>) {
  const f = fields.get(c.field);
  if (!f) return fail('CONDITION_FIELD_UNKNOWN', '条件引用了未发布的字段');
  if (['gt', 'lt'].includes(c.op) && !['number', 'decimal'].includes(f.type))
    fail('CONDITION_INVALID', '数值比较需要数值字段');
  const permitted = f.validation?.options;
  if (permitted && c.op !== 'empty') {
    const targets = Array.isArray(c.value) ? c.value : [c.value];
    if (targets.some((t) => typeof t !== 'string' || !permitted.includes(t)))
      fail('CONDITION_INVALID', '条件引用了不存在的选项');
  }
}
function reachable(start: string, edges: Map<string, string[]>) {
  const seen = new Set<string>(),
    pending = [start];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    pending.push(...(edges.get(id) ?? []));
  }
  return seen;
}
export function validateFlowTopology(input: unknown, forms: ReadonlyMap<string, FormSchema>): FlowDefinition {
  const flow = parse(graphObject, input);
  const nodes = new Map(flow.nodes.map((n) => [n.node_key, n]));
  const errors = (msg: string): never => fail('INVALID_TOPOLOGY', msg);
  if (nodes.size !== flow.nodes.length) errors('节点标识重复');
  const start = flow.nodes.filter((n) => n.kind === 'start');
  if (start.length !== 1 || !flow.nodes.some((n) => n.kind === 'end')) errors('需配置一个起点及至少一个终点');
  const all = new Map<string, Field>();
  for (const form of forms.values())
    for (const f of form.fields) {
      const previous = all.get(f.field_key);
      if (
        previous &&
        (previous.type !== f.type ||
          previous.storage_target !== f.storage_target ||
          previous.excel_column_key !== f.excel_column_key)
      )
        fail('FIELD_MAPPING_CONFLICT', '跨表单字段映射冲突');
      all.set(f.field_key, f);
    }
  const visibleDependencies = new Map<string, Set<string>>();
  for (const form of forms.values())
    for (const f of form.fields)
      for (const rule of f.conditional_rules ?? []) {
        referenced(rule.when, all);
        if (rule.visible !== undefined) {
          if (!visibleDependencies.has(f.field_key)) visibleDependencies.set(f.field_key, new Set());
          visibleDependencies.get(f.field_key)!.add(rule.when.field);
        }
      }
  // Reject cycles that allow hidden fields to make each other writable in a single submission.
  const dependents = new Map<string, string[]>(),
    degree = new Map<string, number>();
  for (const id of all.keys()) {
    const deps = visibleDependencies.get(id) ?? new Set<string>();
    degree.set(id, deps.size);
    for (const parent of deps) {
      if (!dependents.has(parent)) dependents.set(parent, []);
      dependents.get(parent)!.push(id);
    }
  }
  const ready = [...degree.keys()].filter((id) => degree.get(id) === 0);
  while (ready.length) {
    const id = ready.pop()!;
    degree.delete(id);
    for (const child of dependents.get(id) ?? []) {
      const n = degree.get(child)! - 1;
      degree.set(child, n);
      if (n === 0) ready.push(child);
    }
  }
  if (degree.size) fail('CONDITIONAL_CYCLE', '字段显隐规则不可循环依赖');
  const next = new Map<string, string[]>(),
    prior = new Map<string, string[]>();
  const seen = new Set<string>();
  for (const edge of flow.transitions) {
    if (!nodes.has(edge.from) || !nodes.has(edge.to) || edge.from === edge.to) errors('连线目标无效');
    const dedup = JSON.stringify([edge.from, edge.to, edge.when, !!edge.rework, !!edge.fallback]);
    if (seen.has(dedup)) errors('连线重复');
    seen.add(dedup);
    if (edge.when) referenced(edge.when, all);
    if (edge.rework) {
      if (edge.when || edge.fallback) errors('退回线不能附加路由条件');
      continue;
    }
    if (edge.fallback && edge.when) errors('默认分支不能附加条件');
    if (!next.has(edge.from)) next.set(edge.from, []);
    next.get(edge.from)!.push(edge.to);
    if (!prior.has(edge.to)) prior.set(edge.to, []);
    prior.get(edge.to)!.push(edge.from);
  }
  if (reachable(start[0].node_key, next).size !== nodes.size) errors('存在孤立节点');
  const pending = flow.nodes.filter((n) => !prior.get(n.node_key)?.length).map((n) => n.node_key);
  const counts = new Map(flow.nodes.map((n) => [n.node_key, prior.get(n.node_key)?.length ?? 0]));
  let visited = 0;
  while (pending.length) {
    const id = pending.pop()!;
    visited++;
    for (const child of next.get(id) ?? []) {
      const n = counts.get(child)! - 1;
      counts.set(child, n);
      if (!n) pending.push(child);
    }
  }
  if (visited !== nodes.size) errors('正向流转不可循环，请使用退回连线');
  for (const n of flow.nodes) {
    const edges = flow.transitions.filter((e) => e.from === n.node_key),
      forward = edges.filter((e) => !e.rework),
      rework = edges.filter((e) => e.rework);
    const incoming = prior.get(n.node_key) ?? [];
    if (
      (n.kind === 'start' && incoming.length) ||
      (n.kind === 'end' && forward.length) ||
      (n.kind !== 'end' && !forward.length)
    )
      errors('起终点或出边不完整');
    if (n.kind === 'parallel_fork') {
      if (
        forward.length < 2 ||
        forward.some((e) => e.when || e.fallback) ||
        new Set(forward.map((e) => e.to)).size !== forward.length
      )
        errors('并发节点需要不同的无条件出口');
    } else if (forward.length > 1) {
      if (forward.filter((e) => e.fallback).length !== 1 || forward.some((e) => !e.fallback && !e.when))
        errors('多出口节点需配置条件和一个默认分支');
    } else if (forward[0]?.when) errors('条件分支缺少默认出口');
    if (
      (n.kind === 'decision' && forward.length < 2) ||
      (n.kind === 'parallel_join' && (incoming.length < 2 || forward.length !== 1))
    )
      errors('分支或汇合节点连接不完整');
    if (
      (['approval', 'decision'].includes(n.kind) && n.allowed_actions.includes('reject') !== Boolean(rework.length)) ||
      rework.length > 1 ||
      (rework.length && !['approval', 'decision'].includes(n.kind))
    )
      errors('退回动作与退回线不一致');
    if (rework.some((e) => !reachable(n.node_key, prior).has(e.to))) errors('退回仅能流向前置节点');
    if (new Set(n.allowed_actions).size !== n.allowed_actions.length) errors('节点动作重复');
    if (n.allowed_actions.some((a) => ['approve', 'reject'].includes(a) && !['approval', 'decision'].includes(n.kind)))
      errors('审核动作仅用于审核节点');
    if (['end', 'parallel_fork', 'parallel_join'].includes(n.kind) && n.allowed_actions.length)
      errors('自动节点不可配置人工动作');
    if (n.auto_advance_when_complete && !n.allowed_actions.includes('supplement')) errors('自动推进需启用补录');
    if (['task', 'approval'].includes(n.kind) && !n.allowed_actions.length) errors('人工节点缺少办理动作');
    const policy = n.assignee_policy;
    if (
      (['role', 'user'].includes(policy.kind) && !policy.id) ||
      (policy.kind === 'category_role' && (!policy.routes || !Object.keys(policy.routes).length))
    )
      errors('责任人策略不完整');
    const form = n.form_version_id ? forms.get(n.form_version_id) : undefined;
    if ((n.form_version_id && !form) || (n.allowed_actions.length && !form))
      fail('FORM_VERSION_INVALID', '节点需要有效的已发布表单版本');
    const categoryIds = Object.values(n.category_forms ?? {});
    if (categoryIds.some(id => !forms.has(id)) || (categoryIds.length && !form))
      fail('FORM_VERSION_INVALID', '请检查类别表单与其他类别通用表单');
    for (const id of [n.receipt_form_version_id, n.inspection_form_version_id]) {
      if (!id) continue;
      const template = forms.get(id);
      if (n.node_key !== 'N2_WAREHOUSE_IN' || !template) fail('FORM_VERSION_INVALID', '请在收样入库节点选择已发布的表单');
      if (template.fields.some(f => !f.storage_target.startsWith('extra:') || f.computed ||
        f.conditional_rules?.length || f.validation?.pattern || ['file','image','reference'].includes(f.type)))
        errors('收样和质检表仅支持文本、数字、日期和选项，附件请使用表内上传入口');
    }
    const ids = formVersionIds(n);
    if (new Set(ids).size !== ids.length) errors('同一节点不可重复挂载表单版本');
    for (const binding of n.form_bindings ?? []) {
      if (n.node_key === 'N1_SUBMIT' || !n.allowed_actions.length || isBlindReviewNode(n.node_key)) errors('附表仅支持非盲审人工节点');
      if (binding.role_id === 'external_buyer') errors('外部买手不能办理内部附表');
      const bound = forms.get(binding.form_version_id);
      if (!bound) fail('FORM_VERSION_INVALID', '附表版本不存在');
      if (bound.fields.some(f => systemField(f) || f.computed || f.conditional_rules?.length)) errors('独立样品附表暂不支持系统字段、计算或条件联动');
    }
    const own = new Map([...(form?.fields ?? []), ...categoryIds.flatMap(id => forms.get(id)!.fields)]
      .map((f) => [f.field_key, f]));
    for (const row of [n.field_permissions, ...Object.values(n.role_permissions ?? {})])
      for (const [field, mode] of Object.entries(row)) {
        const f = own.get(field);
        if (!f) return fail('FIELD_UNKNOWN', '权限矩阵引用未绑定字段');
        if ((systemField(f) || f.computed) && mode !== 'hidden' && mode !== 'readonly')
          fail('FIELD_READONLY', '系统或计算字段不可配置为可写');
      }
    if (isBlindReviewNode(n.node_key))
      for (const f of own.values()) {
        if (f.conditional_rules?.some((rule) => blindField(n.node_key, all.get(rule.when.field)!)))
          fail('BLIND_DEPENDENCY', '盲审展示规则不可依赖买手身份');
      }
  }
  return flow;
}

async function registry(tx: TransactionContext, form: FormSchema) {
  for (const f of [...form.fields].sort((a, b) => a.field_key.localeCompare(b.field_key))) {
    const values = [f.field_key, f.storage_target, f.excel_column_key, f.type];
    await tx.query(
      'INSERT INTO wf_field_registry(field_key,storage_target,excel_column_key,type) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      values,
    );
    const found = await tx.query(
      'SELECT 1 FROM wf_field_registry WHERE field_key=$1 AND storage_target=$2 AND excel_column_key=$3 AND type=$4',
      values,
    );
    if (!found.rowCount) fail('FIELD_MAPPING_CONFLICT', '已发布字段或 Excel 列的映射冲突', 409);
  }
}
async function rootRow(tx: TransactionContext, domain: Domain, id: string, lock = false) {
  const c = config[domain];
  return (
    await tx.query<Root>(
      'SELECT ' +
        attrs +
        ' FROM ' +
        c.root +
        " WHERE id=$1 AND deleted_at IS NULL AND draft ? '" +
        c.marker +
        "'" +
        (lock ? ' FOR UPDATE' : ''),
      [id],
    )
  ).rows[0];
}
function check(root: Root | undefined, expected: number) {
  if (!root) fail('DEFINITION_NOT_FOUND', '定义不存在', 404);
  assertVersionMatch(root!.version, expected, () => fail('CONFLICT_VERSION_MISMATCH', '定义已更新，请刷新', 409));
  if (root!.state === 'archived') fail('DEFINITION_ARCHIVED', '定义已归档', 409);
}
async function validateGraph(tx: TransactionContext, input: unknown) {
  const preliminary = parse(graphObject, input);
  const ids = [
    ...new Set(preliminary.nodes.flatMap(formVersionIds)),
  ];
  const forms = await tx.query<{ id: string; snapshot: unknown }>(
    'SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[]) AND deleted_at IS NULL FOR SHARE',
    [ids],
  );
  const flow = validateFlowTopology(input, new Map(forms.rows.map((r) => [r.id, parseForm(r.snapshot)])));
  const roleIds = new Set<string>(),
    users = new Set<string>(),
    depts = new Set<string>();
  for (const n of flow.nodes) {
    for (const binding of n.form_bindings ?? []) roleIds.add(binding.role_id);
    for (const role of Object.keys(n.role_permissions ?? {})) roleIds.add(role);
    const a = n.assignee_policy;
    if (a.kind === 'role') {
      if (a.id) roleIds.add(a.id);
      // resolveAssignment creates a task for each selected role key.
      for (const role of Object.keys(a.routes ?? {})) roleIds.add(role);
    }
    if (a.kind === 'user' && a.id) users.add(a.id);
    if (a.kind === 'department_head' && a.id) depts.add(a.id);
    if (a.kind === 'category_role') for (const role of Object.values(a.routes ?? {})) roleIds.add(role);
  }
  for (const [table, items] of [
    ['sys_role', roleIds],
    ['sys_user', users],
    ['sys_dept', depts],
  ] as const)
    if (items.size) {
      const result = await tx.query(
        'SELECT id FROM ' +
          table +
          ' WHERE id=ANY($1::text[]) AND deleted_at IS NULL' +
          (table === 'sys_user' ? " AND status='active'" : '') +
          ' FOR SHARE',
        [[...items]],
      );
      if (result.rowCount !== items.size) fail('ASSIGNEE_INVALID', '责任人、部门或角色引用不可用');
    }
  return flow;
}

const listArgs = z.strictObject({
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
export async function dispatchFlowDefinition(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown = {},
): Promise<unknown> {
  const [kind, op] = action.split('.');
  if (kind !== 'form' && kind !== 'workflow') return fail('ACTION_UNKNOWN', '未知定义操作', 400);
  const domain = kind as Domain,
    c = config[domain],
    idKey = byId[domain];
  await requirePermissions(tx, actor, [
    ['publish', 'archive'].includes(op) ? 'workflow:def:publish' : 'workflow:def:manage',
  ]);
  if (op === 'list') {
    const q = parse(listArgs, input);
    const result = await tx.query(
      'SELECT ' +
        attrs +
        ' FROM ' +
        c.root +
        " WHERE deleted_at IS NULL AND draft ? '" +
        c.marker +
        "' ORDER BY updated_at DESC,id LIMIT $1 OFFSET $2",
      [...pageWindow(q.page, q.pageSize)],
    );
    return {
      page: q.page,
      pageSize: q.pageSize,
      hasMore: result.rows.length > q.pageSize,
      rows: result.rows.slice(0, q.pageSize),
    };
  }
  if (op === 'getVersion') {
    const { versionId } = parse(z.strictObject({ versionId: versionKey }), input);
    const row = (
      await tx.query(
        'SELECT id,number,snapshot,created_at FROM ' +
          c.versions +
          " WHERE id=$1 AND deleted_at IS NULL AND snapshot ? '" +
          c.marker +
          "'",
        [versionId],
      )
    ).rows[0];
    return row ?? fail('VERSION_NOT_FOUND', '版本不存在', 404);
  }
  const values = parse(z.record(z.string(), z.unknown()), input);
  const id = parse(versionKey, values[idKey]);
  if (op === 'listVersions') {
    const q = parse(listArgs, Object.fromEntries(Object.entries(values).filter(([k]) => k !== idKey)));
    const result = await tx.query(
      'SELECT id,number,created_at FROM ' +
        c.versions +
        ' WHERE ' +
        c.parent +
        "=$1 AND deleted_at IS NULL AND snapshot ? '" +
        c.marker +
        "' ORDER BY number DESC LIMIT $2 OFFSET $3",
      [id, ...pageWindow(q.page, q.pageSize)],
    );
    return paginate(result.rows, q.pageSize);
  }
  if (!['saveDraft', 'publish', 'archive'].includes(op)) fail('ACTION_UNKNOWN', '未知定义操作', 400);
  const expected = parse(revision, values.expectedVersion);
  parse(
    z.strictObject({
      [idKey]: versionKey,
      expectedVersion: revision,
      ...(op === 'saveDraft' && { name: label, draft: z.unknown() }),
    }),
    input,
  );
  const root = await rootRow(tx, domain, id, true);
  let result;
  if (op === 'saveDraft') {
    const draft = domain === 'form' ? parse(draftForm, values.draft) : parse(draftFlow, values.draft);
    if (Buffer.byteLength(JSON.stringify(draft)) > 512 * 1024) fail('DEFINITION_TOO_LARGE', '定义超过容量上限');
    if (expected === 0) {
      const inserted = await tx.query(
        'INSERT INTO ' + c.root + '(id,name,draft) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING ' + attrs,
        [id, parse(label, values.name), JSON.stringify(draft)],
      );
      if (!inserted.rowCount) fail('CONFLICT_VERSION_MISMATCH', '标识已存在', 409);
      result = inserted.rows[0];
    } else {
      check(root, expected);
      result = (
        await tx.query(
          'UPDATE ' +
            c.root +
            ' SET draft=$3,name=$4,version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING ' +
            attrs,
          [id, expected, JSON.stringify(draft), parse(label, values.name)],
        )
      ).rows[0];
    }
  } else {
    check(root, expected);
    if (op === 'archive') {
      result = (
        await tx.query(
          'UPDATE ' +
            c.root +
            " SET state='archived',version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING id,state,version",
          [id, expected],
        )
      ).rows[0];
    } else {
      let snapshot;
      if (domain === 'form') {
        snapshot = parseForm(root!.draft);
        if (['preparation-bom', 'preparation-design', 'preparation-risk'].includes(id) &&
          snapshot.fields.some(f => ['file','image','reference'].includes(f.type) || f.computed || f.conditional_rules?.length || systemField(f)))
          fail('FORM_VERSION_INVALID', '准备表单支持文本、数字、日期和选项字段');
        await registry(tx, snapshot);
      } else snapshot = await validateGraph(tx, root!.draft);
      const versionId = randomUUID();
      const stored = await tx.query(
        'INSERT INTO ' +
          c.versions +
          ' (id,' +
          c.parent +
          ',number,snapshot) SELECT $1,$2,COALESCE(max(number),0)+1,$3::jsonb FROM ' +
          c.versions +
          ' WHERE ' +
          c.parent +
          '=$2 RETURNING id,number,snapshot',
        [versionId, id, JSON.stringify(snapshot)],
      );
      const updated = await tx.query(
        'UPDATE ' +
          c.root +
          " SET state='active',active_version_id=$3,version=version+1,updated_at=now() WHERE id=$1 AND version=$2 RETURNING version",
        [id, expected, versionId],
      );
      result = { ...stored.rows[0], version: updated.rows[0].version };
    }
  }
  await tx.query('INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES($1,$2,$3,$4,$5)', [
    randomUUID(),
    actor.userId,
    action,
    id,
    { version: result.version },
  ]);
  return result;
}
