import { z } from 'zod';
import type { TransactionContext as Tx } from './database.ts';
import { conflict, denied, loadAccess, requirePermissions, type Actor } from './rbac-access.ts';
import { fail, versionKey, type FlowDefinition, type FormSchema } from './flow-fields.ts';
import { canWriteWorkbookField } from './projection/workbook.ts';
import { actionFor, colSchema, modeSchema, parse, type Template } from './excel-shared.ts';

export async function template(tx: Tx, id: string, enabled = true) {
  const t = (
    await tx.query<Template>(
      'SELECT * FROM biz_excel_template WHERE id=$1 AND workflow_version_id IS NOT NULL AND deleted_at IS NULL FOR SHARE',
      [id],
    )
  ).rows[0];
  if (!t || (enabled && !t.enabled)) fail('TEMPLATE_UNAVAILABLE', '模板不存在或已停用', 404);
  return t;
}
export async function schema(tx: Tx, t: Template, nodeKey = t.target_node_key, history = false) {
  const row = (
    await tx.query<{ graph: FlowDefinition; active: string; state: string; definition_id: string }>(
      'SELECT v.snapshot AS graph,d.active_version_id AS active,d.state,d.id AS definition_id FROM wf_definition_version v JOIN wf_definition d ON d.id=v.definition_id WHERE v.id=$1 AND v.deleted_at IS NULL AND d.deleted_at IS NULL',
      [t.workflow_version_id],
    )
  ).rows[0];
  const forms = (
    await tx.query<{ id: string; snapshot: FormSchema }>(
      'SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[])',
      [[...new Set(row?.graph.nodes.map((n) => n.form_version_id).filter(Boolean) ?? [])]],
    )
  ).rows;
  return bindTemplate(t, nodeKey, row, forms, history);
}
export function bindTemplate(
  t: Template,
  nodeKey: string,
  row: { graph: FlowDefinition; active: string; state: string; definition_id: string },
  forms: { id: string; snapshot: FormSchema }[],
  history = false,
) {
  if (![t.target_node_key, ...(t.fields?.node_keys ?? [])].includes(nodeKey)) denied();
  const n = row?.graph.nodes.find((n) => n.node_key === nodeKey);
  if (!n || !n.form_version_id) fail('NODE_MISMATCH', '模板绑定的流程节点不存在');
  if (
    !history &&
    t.mode === 'batch_create' &&
    (n.kind !== 'start' || row.active !== t.workflow_version_id || row.state !== 'active')
  )
    fail('TEMPLATE_INACTIVE_VERSION', '建档模板必须绑定当前生效版本的起始节点', 409);
  if (
    t.id === 'warehouse_inbound_list' &&
    nodeKey !== t.target_node_key &&
    !n.allowed_actions.includes('supplement') &&
    n.allowed_actions.includes('update')
  )
    t.mode = 'batch_update';
  if (!n.allowed_actions.includes(actionFor(t.mode))) fail('ACTION_NOT_ALLOWED', '模板模式与节点动作不匹配');
  const f = forms.find((f) => f.id === n.form_version_id)?.snapshot;
  if (!f) fail('FORM_VERSION_MISSING', '表单版本缺失');
  return {
    node: n,
    form: f,
    forms: forms.map((f) => f.snapshot),
    definitionId: row.definition_id,
    nodes: new Map(row.graph.nodes.map((n) => [n.node_key, n])),
    formsById: new Map(forms.map((f) => [f.id, f.snapshot])),
  };
}
export async function manage(tx: Tx, actor: Actor, action: string, input: unknown) {
  await requirePermissions(tx, actor, ['workflow:def:manage']);
  if (action === 'excel.toggleTemplate') {
    const p = parse(
      z.object({ id: versionKey, expectedVersion: z.number().int().positive(), enabled: z.boolean() }),
      input,
    );
    const r = await tx.query(
      'UPDATE biz_excel_template SET enabled=$3,version=version+1,updated_at=now() WHERE id=$1 AND version=$2 AND deleted_at IS NULL RETURNING *',
      [p.id, p.expectedVersion, p.enabled],
    );
    if (!r.rowCount) conflict();
    return r.rows[0];
  }
  const p = await validateTemplate(
    input,
    async (t) => schema(tx, t),
    async (id) => template(tx, id, false),
  );
  const id = p.id;
  const args = [
    id,
    p.name,
    p.template_code,
    p.workflow_version_id,
    p.target_node_key,
    p.mode,
    JSON.stringify(p.columns_json),
    p.tamper_policy,
    p.layout_type,
  ];
  const sql =
    p.expectedVersion === 0
      ? "INSERT INTO biz_excel_template(id,name,template_code,workflow_version_id,target_node_key,mode,columns_json,tamper_policy,layout,fields) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'{}') ON CONFLICT DO NOTHING RETURNING *"
      : 'UPDATE biz_excel_template SET name=$2,template_code=$3,workflow_version_id=$4,target_node_key=$5,mode=$6,columns_json=$7,tamper_policy=$8,layout=$9,version=version+1,updated_at=now() WHERE id=$1 AND version=$10 AND deleted_at IS NULL RETURNING *';
  const r = await tx.query(sql, p.expectedVersion ? [...args, p.expectedVersion] : args);
  if (!r.rowCount) conflict();
  return r.rows[0];
}
export async function validateTemplate(
  input: unknown,
  bind: (t: Template) => Promise<Binding>,
  load: (id: string) => Promise<Template>,
) {
  const p = parse(
    z.object({
      id: versionKey.optional(),
      expectedVersion: z.number().int().min(0),
      template_code: versionKey,
      name: z.string().trim().min(1).max(128),
      workflow_version_id: versionKey,
      target_node_key: versionKey,
      mode: modeSchema,
      layout_type: z.enum(['list_table', 'structured_form']).default('list_table'),
      columns_json: z.array(colSchema).min(1).max(128),
      tamper_policy: z.enum(['reject_row', 'ignore_readonly']).default('reject_row'),
    }),
    input,
  );
  const id = p.id ?? p.template_code;

  const old = p.expectedVersion ? await load(id) : null;
  if (p.layout_type === 'structured_form' && (!old || old.layout !== 'structured_form'))
    fail('LAYOUT_REQUIRED', '结构化模板需要已配置的 BOM 骨架');
  const t: Template = {
    ...p,
    id,
    layout: p.layout_type,
    fields: old?.fields ?? {},
    version: p.expectedVersion,
    enabled: true,
  };
  const { node, form } = await bind(t);
  const keys = new Set<string>(),
    titles = new Set<string>(),
    fields = new Set<string>();
  if (
    p.columns_json.some(
      (c, i) =>
        c.col_index !== i + 1 ||
        keys.has(c.column_key) ||
        !keys.add(c.column_key) ||
        titles.has(c.header_label) ||
        !titles.add(c.header_label) ||
        fields.has(c.field_key) ||
        !fields.add(c.field_key),
    )
  )
    fail('COLUMN_DUPLICATE', '列、字段或表头重复，或列序号不连续');
  for (const c of p.columns_json) {
    const f = form.fields.find((f) => f.field_key === c.field_key);
    if (c.is_key_column && (c.is_editable || c.field_key !== 'sample_code'))
      fail('KEY_COLUMN_INVALID', '样品编码必须只读');
    if (!f && !(c.is_key_column && c.field_key === 'sample_code')) fail('FIELD_UNKNOWN', '模板字段不存在');
    if (
      c.is_editable &&
      (!f || f.computed || !canWriteWorkbookField(t.mode, node.field_permissions[c.field_key] ?? 'hidden'))
    )
      fail('COLUMN_FORBIDDEN', '目标节点不允许编辑此列', 403);
  }
  if (t.mode !== 'batch_create' && !p.columns_json.some((c) => c.is_key_column))
    fail('KEY_COLUMN_REQUIRED', '更新模板需要只读样品编码');
  return { ...p, id };
}
export type Binding = Awaited<ReturnType<typeof schema>>;
export async function nodeFor(tx: Tx, t: Template, actor: Actor, ids: string[], given?: string) {
  if (given || t.layout !== 'structured_form') return given ?? t.target_node_key;
  if (ids.length !== 1) fail('ONE_SAMPLE_REQUIRED', 'BOM 工作簿只对应一个样品');
  const roles = (await loadAccess(tx, actor.userId, actor.clientScope)).roleIds;
  const q = await tx.query(
    `SELECT t.node_id FROM wf_task t JOIN wf_instance i ON i.id=t.instance_id WHERE i.sample_id=$1 AND i.definition_version_id=$2 AND t.node_id=ANY($3::text[]) AND t.status IN ('active','ready','needs_rework') AND (t.assignee_user_id=$4 OR t.assignee_role_id=ANY($5::text[])) ORDER BY t.node_id DESC LIMIT 1`,
    [ids[0], t.workflow_version_id, [t.target_node_key, ...(t.fields.node_keys ?? [])], actor.userId, roles],
  );
  if (!q.rowCount) denied();
  return q.rows[0].node_id;
}
