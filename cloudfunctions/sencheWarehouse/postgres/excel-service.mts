import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext as Tx } from './database.mts';
import {
  accessibleSampleIds,
  assertSampleAccess,
  loadAccess,
  requirePermissions,
  denied,
  conflict,
  type Actor,
} from './rbac-access.mts';
import {
  computeFieldPatches,
  evaluateFieldPermissions,
  projectFields,
  readFieldValues,
  fail,
  versionKey,
  type FormSchema,
  type FlowDefinition,
  type Values,
  type ActionType,
} from './flow-fields.mts';
import { claimExcelFiles, stageExcelFile, listStagedExcelFiles } from './excel-files.mts';
import { startFlowInstance, executeFlowAction } from './flow-runtime.mts';
import { pricingCategoryRouter } from './flow-preset.mts';
import { visibleDiffs, scopedReceiptRow } from './excel-job-views.mts';
import { buildWorkbook, inspectWorkbook, parseImport, createReceipt } from './excel-workbook.mts';
import { structuredBomLayout, recomputeBom } from './excel-layout.mts';
export type ExcelFiles = {
  secret: string;
  workspaceId: string;
  upload: (path: string, bytes: Buffer) => Promise<string>;
  url: (id: string) => Promise<string>;
};
const limit = 2000;
const fileLimit = 4 * 1024 * 1024;
const modeSchema = z.enum(['batch_create', 'batch_supplement', 'batch_update']);
const pageShape = {
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
};
const colSchema = z.object({
  col_index: z.number().int().min(1).max(256),
  column_key: versionKey,
  field_key: versionKey,
  header_label: z.string().trim().min(1).max(128),
  is_editable: z.boolean(),
  is_key_column: z.boolean().default(false),
  is_required: z.boolean().default(false),
  data_validation: z.record(z.string(), z.unknown()).optional(),
});
type Column = z.infer<typeof colSchema>;
type Template = {
  id: string;
  template_code: string;
  name: string;
  workflow_version_id: string;
  target_node_key: string;
  mode: z.infer<typeof modeSchema>;
  columns_json: Column[];
  layout: 'list_table' | 'structured_form';
  tamper_policy: 'reject_row' | 'ignore_readonly';
  version: number;
  enabled: boolean;
  fields: { node_keys?: string[] };
};
type Row = {
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  values: Values;
  editableKeys: string[];
  visibleKeys: string[];
};
function parse<T>(schema: z.ZodType<T>, value: unknown) {
  const r = schema.safeParse(value);
  if (!r.success) fail('INVALID_ARGUMENT', 'Excel 参数无效', 400);
  return r.data;
}
const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const canWrite = (mode: Template['mode'], permission: string) =>
  mode === 'batch_create'
    ? ['editable', 'supplement_only', 'fill_once'].includes(permission)
    : mode === 'batch_update'
      ? permission === 'editable'
      : ['supplement_only', 'editable'].includes(permission);
const grant = (mode: Template['mode']) =>
  mode === 'batch_create'
    ? 'sample:record:create'
    : mode === 'batch_supplement'
      ? 'sample:record:supplement'
      : 'sample:record:update';
const actionFor = (mode: Template['mode']): ActionType =>
  mode === 'batch_create' ? 'submit' : mode === 'batch_update' ? 'update' : 'supplement';
async function template(tx: Tx, id: string, enabled = true) {
  const t = (
    await tx.query<Template>(
      'SELECT * FROM biz_excel_template WHERE id=$1 AND workflow_version_id IS NOT NULL AND deleted_at IS NULL FOR SHARE',
      [id],
    )
  ).rows[0];
  if (!t || (enabled && !t.enabled)) fail('TEMPLATE_UNAVAILABLE', '模板不存在或已停用', 404);
  return t;
}
async function schema(tx: Tx, t: Template, nodeKey = t.target_node_key, history = false) {
  if (![t.target_node_key, ...(t.fields?.node_keys ?? [])].includes(nodeKey)) denied();
  const row = (
    await tx.query<{ graph: FlowDefinition; active: string; state: string; definition_id: string }>(
      'SELECT v.snapshot AS graph,d.active_version_id AS active,d.state,d.id AS definition_id FROM wf_definition_version v JOIN wf_definition d ON d.id=v.definition_id WHERE v.id=$1 AND v.deleted_at IS NULL AND d.deleted_at IS NULL',
      [t.workflow_version_id],
    )
  ).rows[0];
  const n = row?.graph.nodes.find((n) => n.node_key === nodeKey);
  if (!n || !n.form_version_id) fail('NODE_MISMATCH', '模板绑定的流程节点不存在');
  if (
    !history && t.mode === 'batch_create' &&
    (n.kind !== 'start' || row.active !== t.workflow_version_id || row.state !== 'active')
  )
    fail('TEMPLATE_INACTIVE_VERSION', '建档模板必须绑定当前生效版本的起始节点', 409);
  if(t.id==='warehouse_inbound_list' && nodeKey!==t.target_node_key && !n.allowed_actions.includes('supplement') && n.allowed_actions.includes('update'))t.mode='batch_update';
  if(!n.allowed_actions.includes(actionFor(t.mode)))fail('ACTION_NOT_ALLOWED','模板模式与节点动作不匹配');
  const forms = (
    await tx.query<{ id: string; snapshot: FormSchema }>(
      'SELECT id,snapshot FROM wf_form_version WHERE id=ANY($1::text[])',
      [[...new Set(row.graph.nodes.map((n) => n.form_version_id).filter(Boolean))]],
    )
  ).rows;
  const f = forms.find((f) => f.id === n.form_version_id)?.snapshot;
  if (!f) fail('FORM_VERSION_MISSING', '表单版本缺失');
  return { node: n, form: f, forms: forms.map((f) => f.snapshot), definitionId: row.definition_id, nodes: new Map(row.graph.nodes.map(n=>[n.node_key,n])), formsById:new Map(forms.map(f=>[f.id,f.snapshot])) };
}
async function manage(tx: Tx, actor: Actor, action: string, input: unknown) {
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
  const old = p.expectedVersion ? await template(tx, id, false) : null;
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
  const { node, form } = await schema(tx, t);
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
      (!f || f.computed || !canWrite(t.mode, node.field_permissions[c.field_key] ?? 'hidden'))
    )
      fail('COLUMN_FORBIDDEN', '目标节点不允许编辑此列', 403);
  }
  if (t.mode !== 'batch_create' && !p.columns_json.some((c) => c.is_key_column))
    fail('KEY_COLUMN_REQUIRED', '更新模板需要只读样品编码');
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
type Binding = Awaited<ReturnType<typeof schema>>;
const empty = (v: unknown) => v == null || v === '' || (Array.isArray(v) && !v.length);
async function dataset(tx: Tx, actor: Actor, t: Template, b: Binding, ids: string[], filePermission: string, history = false) {
  const { roleIds } = await loadAccess(tx, actor.userId, actor.clientScope);
  const creating = t.mode === 'batch_create',
    code = grant(t.mode);
  await requirePermissions(tx, actor, [code, ...(creating ? ['workflow:node:submit'] : [])]);
  const both = async () => {
    const requested = ids.length ? ids : undefined;
    const a = new Set(await accessibleSampleIds(tx, actor, code, requested)),
      d = await accessibleSampleIds(tx, actor, filePermission, requested);
    return d.filter((id) => a.has(id));
  };
  const permitted = creating && !history ? [] : await both();
  const idSet = new Set(permitted);
  const selected = ids.length ? ids.filter((id) => idSet.has(id)) : permitted;
  if (!history && !ids.length && !creating && selected.length > limit) fail('SELECT_SAMPLES', '请选择最多 2000 项样品');
  const emptyCreate: Values[] = creating ? [
        {
          id: null,
          code: null,
          version: null,
          owner_id: actor.userId,
          status: b.node.stage_code,
          extra_data: {},
        } as Values,
      ] : [];
  const samples = creating && !history ? emptyCreate : [...emptyCreate, ...(
        await tx.query(
          `SELECT s.*,u.name AS owner_name,u.phone_masked AS buyer_phone,
 ${history ? `COALESCE((SELECT cur.node_id FROM wf_task cur WHERE cur.instance_id=i.id AND cur.deleted_at IS NULL
 AND cur.status IN ('active','ready','needs_rework') AND (cur.assignee_user_id=$4 OR cur.assignee_role_id=ANY($5::text[]))
 ORDER BY CASE WHEN cur.node_id IN ('N6B_PRICING_BOM','N6C_QC_AUDIT') THEN 0 ELSE 1 END,cur.created_at,cur.id LIMIT 1), i.current_node_key)` : 'NULL'} AS projection_node
 FROM biz_sample s JOIN wf_instance i ON i.sample_id=s.id AND i.configured_flow AND i.deleted_at IS NULL AND ($6 OR i.status='active')
 JOIN wf_task t ON t.instance_id=i.id AND t.node_id=$2 AND t.deleted_at IS NULL AND ($6 OR t.status IN ('active','ready','needs_rework'))
 LEFT JOIN sys_user u ON u.id=s.owner_id WHERE i.definition_version_id=$3 AND s.id=ANY($1::text[]) AND s.deleted_at IS NULL AND (t.assignee_user_id=$4 OR t.assignee_role_id=ANY($5::text[])) ORDER BY s.id LIMIT 2001`,
          [history ? ids.filter(id => idSet.has(id)) : selected, b.node.node_key, t.workflow_version_id, actor.userId, roleIds, history],
        )
      ).rows];
  const references = new Map<string, Set<string>>(),
    choices = new Map<string, string[]>(),
    paths = new Map<string, string[]>();
  for (const table of [
    ...new Set(b.form.fields.map((f) => f.reference).filter((v): v is NonNullable<typeof v> => !!v)),
  ]) {
    const sql =
      table === 'biz_category'
        ? `WITH RECURSIVE tree AS (SELECT id,ARRAY[name] AS path FROM biz_category WHERE parent_id IS NULL AND deleted_at IS NULL UNION ALL SELECT c.id,t.path||c.name FROM biz_category c JOIN tree t ON t.id=c.parent_id WHERE c.deleted_at IS NULL) SELECT id,path FROM tree`
        : 'SELECT id FROM ' +
          table +
          ' WHERE deleted_at IS NULL' +
          (table === 'sys_user' ? " AND status='active'" : '');
    const q = await tx.query(sql);
    references.set(table, new Set(q.rows.map((v) => v.id)));
    if (table === 'biz_category') for (const r of q.rows) paths.set(r.id, r.path);
    if (table !== 'sys_user')
      choices.set(
        table,
        q.rows.map((v) => v.id),
      );
  }
  const rows = new Map<string, Row>(),
    valuesById = new Map<string, Values>();
  for (const sample of samples) {
    const current = readFieldValues(b.forms, sample);
    if (b.definitionId === 'standard-sample-v1')
      Object.assign(current, {
        category_family:
          pricingCategoryRouter(
            String(sample.category_id ?? ''),
            paths.get(String(sample.category_id)) ?? [],
          ) === 'pricing_food'
            ? 'food'
            : 'nonfood',
        owner_id: sample.owner_id,
        owner_name: sample.owner_name,
        buyer_phone: sample.buyer_phone,
        sample_code: sample.code,
      });
    const candidate=t.layout==='structured_form' ? {...current,[bomSide(b)+'_bom_format']:'text'} : current;
    const fields = projectFields(b.node, b.form, candidate, roleIds),
      values: Values = {},
      editableKeys: string[] = [],
      visibleKeys: string[] = [];
    const currentNode=history ? b.nodes.get(String(sample.projection_node)) : undefined;
    const currentForm=currentNode?.form_version_id ? b.formsById.get(currentNode.form_version_id) : undefined;
    const currentKeys=currentNode && currentForm ? new Set(projectFields(currentNode,currentForm,candidate,roleIds).map(f=>f.field_key)) : null;
    for (const f of fields) {
      if(currentKeys && !currentKeys.has(f.field_key)) continue;
      values[f.field_key] = f.value;
      visibleKeys.push(f.field_key);
      if (
        canWrite(t.mode, f.permission) &&
        (!(
          f.permission === 'supplement_only' ||
          f.permission === 'fill_once' ||
          t.mode === 'batch_supplement'
        ) ||
          empty(f.value))
      )
        editableKeys.push(f.field_key);
    }
    if (t.mode !== 'batch_create' && (!currentKeys || currentKeys.has('sample_code'))) {
      values.sample_code = sample.code;
      visibleKeys.push('sample_code');
    }
    rows.set(String(sample.id), {
      sampleId: sample.id as string | null,
      sampleCode: sample.code as string | null,
      expectedVersion: sample.version as number | null,
      values,
      editableKeys,
      visibleKeys,
    });
    valuesById.set(String(sample.id), current);
  }
  return { rows, valuesById, references, choices, roleIds };
}
type Data = Awaited<ReturnType<typeof dataset>>;
const bomSide = (b: Binding) =>
  b.node.node_key === 'N6A_BUYER_DETAIL' ? ('buyer' as const) : ('pricing' as const);
function buyerReferenceValues(row: { visibleKeys: string[]; values: Values }): Values {
  if (!row.visibleKeys.includes('buyer_bom_lines')) return {};
  try { return JSON.parse(String(row.values.buyer_bom_lines)) ?? {}; } catch { return {}; }
}
function workbook(t: Template, b: Binding, data: Data, actor: Actor, files: ExcelFiles) {
  const side = bomSide(b),
    kind = t.template_code === 'food_bom_form' ? ('food' as const) : ('nonfood' as const);
  const showBuyerReference = side === 'pricing' && [...data.rows.values()].some(r => r.visibleKeys.includes('buyer_bom_lines'));
  const layout = t.layout === 'structured_form' ? structuredBomLayout(kind, side, showBuyerReference) : undefined;
  const initial =
    b.node.node_key === t.target_node_key
      ? t.columns_json
      : b.form.fields
          .filter(
            (f) =>
              (b.node.field_permissions[f.field_key] && b.node.field_permissions[f.field_key] !== 'hidden') ||
              f.field_key === 'sample_code',
          )
          .map((f, i) => ({
            col_index: i + 1,
            column_key: f.excel_column_key,
            field_key: f.field_key,
            header_label: f.label,
            is_key_column: f.field_key === 'sample_code',
            is_editable: canWrite(t.mode, b.node.field_permissions[f.field_key] ?? 'hidden'),
            is_required: !!f.validation?.required,
          }));
  const columns = initial.map((c) => {
    const f = b.form.fields.find((f) => f.field_key === c.field_key);
    return {
      ...c,
      type: f?.type,
      options: f?.validation?.options ?? (f?.reference ? data.choices.get(f.reference) : undefined),
      min: f?.validation?.min,
      max: f?.validation?.max,
    };
  });
  const rows = [...data.rows.values()].map((r) => {
    if (!layout) return r;
    const family = data.valuesById.get(String(r.sampleId))?.category_family;
    if (kind !== family) fail('CATEGORY_TEMPLATE_MISMATCH', '样品品类与 BOM 模板不一致');
    const buyerReference = showBuyerReference ? buyerReferenceValues(r) : {};
    let raw: Values = {};
    try {
      raw = JSON.parse(String(r.values[side + '_bom_lines'] ?? '{}'));
    } catch {}
    const visibleKeys: string[] = [],
      editableKeys: string[] = [],
      values: Values = {};
    for (const c of layout.cells) {
      if (!c.field_key) continue;
      visibleKeys.push(c.field_key);
      values[c.field_key] = (c.editable ? raw : buyerReference)[c.address] ?? null;
      if (r.editableKeys.includes(side + '_bom_lines') && c.field_key === 'bom_' + c.address && c.editable)
        editableKeys.push(c.field_key);
    }
    return { ...r, values, editableKeys, visibleKeys };
  });
  const bound = layout?.cells.flatMap((c) =>
    c.field_key
      ? [
          {
            field_key: c.field_key,
            column_key: c.field_key,
            header_label: c.address,
            is_editable: c.editable,
            type:
              c.input === 'number'
                ? ('decimal' as const)
                : c.input === 'date'
                  ? ('date' as const)
                  : ('short_text' as const),
          },
        ]
      : [],
  );
  const spec = {
    template_id: t.id,
    template_version: t.version,
    workflow_version_id: t.workflow_version_id,
    target_node_key: b.node.node_key,
    mode: t.mode,
    layout_type: t.layout,
    tamper_policy: t.tamper_policy,
    audience: hash(JSON.stringify([files.workspaceId, actor.userId])),
    columns: bound ?? columns,
    layout,
  };
  return { spec, rows, kind, side };
}
type Detail = {
  rowNumber: number;
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  payload: Values;
  field_diffs: unknown[];
  sourceValues?: Values;
  errors: string[];
  warnings: string[];
  status: string;
};
function summarize(rows: Detail[]) {
  return {
    total: rows.length,
    passed: rows.filter((r) => !r.errors.length).length,
    failed: rows.filter((r) => r.errors.length).length,
  };
}
const display = (d: Detail) => ({
  rowNumber: d.rowNumber,
  status: d.status,
  field_diffs: d.field_diffs,
  errors: d.errors,
  warnings: d.warnings,
});
async function nodeFor(tx: Tx, t: Template, actor: Actor, ids: string[], given?: string) {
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
async function storeFile(files: ExcelFiles, purpose: string, buf: Buffer) {
  const id = await files.upload(
    'excel/' + hash(files.workspaceId).slice(0, 16) + '/' + purpose + '/' + randomUUID() + '.xlsx',
    buf,
  );
  return { id, url: await files.url(id) };
}
async function exportTemplate(tx: Tx, actor: Actor, input: unknown, files: ExcelFiles) {
  const access=await loadAccess(tx,actor.userId,actor.clientScope);
  const download=access.permissions.includes('excel:template:download')?'excel:template:download':'sample:export:xlsx';
  await requirePermissions(tx, actor, [download]);
  const p = parse(
    z.object({
      templateId: versionKey,
      sampleIds: z.array(versionKey).max(limit).default([]),
      nodeKey: versionKey.optional(),
    }),
    input,
  );
  const t = await template(tx, p.templateId),
    b = await schema(tx, t, await nodeFor(tx, t, actor, p.sampleIds, p.nodeKey));
  const d = await dataset(tx, actor, t, b, p.sampleIds, download);
  if (
    t.mode !== 'batch_create' &&
    (!d.rows.size || (p.sampleIds.length && d.rows.size !== new Set(p.sampleIds).size))
  )
    denied();
  const { spec, rows } = workbook(t, b, d, actor, files);
  const f = await storeFile(files, 'templates', await buildWorkbook(spec, rows, files.secret));
  return { fileName: t.name + '.xlsx', url: f.url, expiresIn: 300 };
}
async function preview(tx: Tx, actor: Actor, input: unknown, files: ExcelFiles) {
  await requirePermissions(tx, actor, ['sample:import:xlsx']);
  const p = parse(
    z.object({
      templateId: versionKey,
      contentBase64: z
        .string()
        .min(4)
        .max(Math.ceil(fileLimit / 3) * 4)
        .regex(/^[A-Za-z0-9+/]+={0,2}$/),
    }),
    input,
  );
  const bytes = Buffer.from(p.contentBase64, 'base64');
  if (bytes.length > fileLimit || bytes.toString('base64') !== p.contentBase64)
    fail('FILE_INVALID', 'Excel 文件内容无效');
  const inspected = await inspectWorkbook(bytes, files.secret),
    m = inspected.meta;
  const t = await template(tx, p.templateId);
  if (
    m.template_id !== t.id ||
    m.template_version !== t.version ||
    m.workflow_version_id !== t.workflow_version_id ||
    m.audience !== hash(JSON.stringify([files.workspaceId, actor.userId]))
  )
    fail('TEMPLATE_MISMATCH', '模板、账号或导出版本不匹配', 409);
  if (m.rows.length > limit) fail('ROW_LIMIT', '每次最多导入 2000 行');
  const b = await schema(tx, t, m.target_node_key),
    ids = m.rows.map((r) => r.sampleId).filter((v): v is string => !!v);
  const data = await dataset(tx, actor, t, b, ids, 'sample:import:xlsx'),
    w = workbook(t, b, data, actor, files);
  const parsed = parseImport(inspected, w.spec, w.rows);
  if (!parsed.length || parsed.length > limit) fail('ROW_LIMIT', '导入需包含 1 至 2000 行');
  const seen = new Set<string>(),
    claimed = new Set<string>(),
    logs: Detail[] = [];
  const fileRefs = (
    await tx.query(
      'SELECT file_id,sample_id,node_key,field_key FROM wf_field_attachment WHERE sample_id=ANY($1::text[])',
      [ids],
    )
  ).rows;
  const allowedFiles = new Set(
    fileRefs.map((f) => JSON.stringify([f.sample_id, f.node_key, f.field_key, f.file_id])),
  );
  const reusable =
    t.mode === 'batch_create'
      ? await listStagedExcelFiles(tx, actor, b.node.node_key)
      : new Map<string, Set<string>>();
  for (const r of parsed) {
    const row: Detail = {
      ...r,
      payload: { ...r.payload },
      field_diffs: [],
      errors: [...r.errors],
      warnings: [...r.warnings],
      status: 'valid',
    };
    const actual = data.rows.get(String(row.sampleId));
    try {
      if (!actual) fail('SCOPE_OR_NODE_MISMATCH', '样品不在当前授权节点', 403);
      if (row.sampleId && seen.has(row.sampleId)) fail('DUPLICATE_SAMPLE', '样品重复');
      if (row.sampleId) seen.add(row.sampleId);
      if (actual.expectedVersion !== row.expectedVersion) conflict();
      if (row.errors.length) throw new Error('row');
      if (t.layout === 'structured_form') {
        const lineKey = w.side + '_bom_lines';
        if (!actual.editableKeys.includes(lineKey)) denied();
        let stored: Values = {};
        try {
          stored = JSON.parse(String(actual.values[lineKey] ?? '{}'));
        } catch {}
        for (const [k, v] of Object.entries(row.payload)) stored[k.replace(/^bom_/, '')] = v;
        const calc = recomputeBom(w.kind, w.side, stored, w.side === 'pricing' ? buyerReferenceValues(actual) : undefined);
        for (const [address, value] of Object.entries(r.cachedResults ?? {}))
          if (
            typeof value === 'number' &&
            calc.cells[address] != null &&
            Math.abs(value - calc.cells[address]) > 0.005
          )
            row.warnings.push('FORMULA_CACHE_DIFFERENCE:' + address);
        row.payload = {
          [lineKey]: JSON.stringify(stored),
          [w.side + '_bom_format']: 'text',
          [w.side === 'buyer' ? 'buyer_bom_quote' : 'pricing_guidance_price']: calc.manufacturingQuote,
        };
      }
      const current = data.valuesById.get(String(row.sampleId))!;
      const evaluated = evaluateFieldPermissions(
        b.node,
        b.form,
        current,
        row.payload,
        actionFor(t.mode),
        data.roleIds,
        { excelSupplement: t.mode === 'batch_supplement' },
      );
      const staged = new Set<string>();
      for (const [k, v] of Object.entries(row.payload)) {
        const field = b.form.fields.find((f) => f.field_key === k)!;
        if (field.reference && !empty(v) && !data.references.get(field.reference)?.has(String(v)))
          fail('REFERENCE_INVALID', '引用无效');
        if (['image', 'file'].includes(field.type) && !empty(v))
          for (const file of Array.isArray(v) ? v : [v]) {
            if (!row.sampleId) {
              if (claimed.has(String(file)) || staged.has(String(file)))
                fail('FILE_ALREADY_USED', '建档附件只能用于一个字段');
              staged.add(String(file));
            }
            if (
              row.sampleId
                ? !allowedFiles.has(JSON.stringify([row.sampleId, b.node.node_key, k, file]))
                : !reusable.get(k)?.has(String(file))
            )
              fail('FILE_FORBIDDEN', '附件尚未获授权', 403);
          }
      }
      for (const id of staged) claimed.add(id);
      row.field_diffs = visibleDiffs([
        ...evaluated.field_diffs,
        ...computeFieldPatches(b.forms, evaluated.values).field_diffs,
      ], new Set(projectFields(b.node,b.form,evaluated.values,data.roleIds).map(f=>f.field_key)));
    } catch (e) {
      if (!row.errors.length) row.errors.push(String((e as { code?: string }).code ?? 'ROW_INVALID'));
      row.payload = {};
      row.status = 'invalid';
    }
    logs.push(row);
  }
  const jobId = randomUUID(),
    counts = summarize(logs);
  const receipt = await storeFile(
    files,
    'receipts',
    await createReceipt(logs.map(row=>scopedReceiptRow(row,data.rows.get(String(row.sampleId))?.visibleKeys,
      t.layout==='structured_form'?w.side+'_bom_lines':undefined,new Map(w.spec.columns.map(c=>[c.column_key,c.field_key]))))),
  );
  await tx.query(
    "INSERT INTO biz_excel_import_job(id,template_id,actor_id,file_id,status,template_version,node_key,receipt_file_id,summary,template_snapshot) VALUES($1,$2,$3,$4,'previewed',$5,$6,$7,$8,$9)",
    [jobId, t.id, actor.userId, hash(bytes), t.version, b.node.node_key, receipt.id, JSON.stringify(counts),JSON.stringify(t)],
  );
  await tx.query(
    `INSERT INTO biz_excel_import_row_log(id,job_id,row_number,status,detail) SELECT $1 || '/' || (v->>'rowNumber'),$1,(v->>'rowNumber')::int,v->>'status',v FROM jsonb_array_elements($2::jsonb) v`,
    [jobId, JSON.stringify(logs)],
  );
  return { jobId, status: 'previewed', ...counts, rows: logs.slice(0,50).map(display), hasMore: logs.length>50, receiptUrl: receipt.url };
}
async function createSample(tx: Tx, actor: Actor, t: Template, b: Binding, d: Detail) {
  const id = 'sample-' + randomUUID(),
    typeId = 'type-' + randomUUID();
  const seq = (await tx.query("SELECT nextval('excel_sample_code') AS n")).rows[0].n;
  const source = d.payload;
  const category = String(source.category_id ?? '');
  const cats = category
    ? (
        await tx.query(
          `WITH RECURSIVE path AS (SELECT name,parent_id,1 AS depth FROM biz_category WHERE id=$1 AND deleted_at IS NULL UNION ALL SELECT c.name,c.parent_id,p.depth+1 FROM biz_category c JOIN path p ON c.id=p.parent_id) SELECT name FROM path ORDER BY depth DESC`,
          [category],
        )
      ).rows.map((r) => r.name)
    : [];
  const code = 'EX-' + String(seq).padStart(8, '0'),
    now = new Date().toISOString();
  const extra = {
    quantity: Number(source.sample_quantity ?? 1),
    category: cats,
    typeId,
    submitterId: actor.userId,
    settled: false,
    parcelId: '',
    carrier: '',
    trackingNo: '',
    createdAt: now,
    updatedAt: now,
    receipt: null,
    deleted: false,
  };
  if (!Number.isInteger(extra.quantity) || extra.quantity < 1 || extra.quantity > 10000)
    fail('FIELD_INVALID', '样品数量无效');
  const path = '["state","types"]';
  const ty = {
    id: typeId,
    code: 'EX-T-' + seq,
    name: String(source.name ?? code),
    spec: String(source.product_parameters ?? source.name ?? code),
    category: cats,
    categoryId: category || undefined,
    ownerId: actor.userId,
    visibility: 'public',
    archived: false,
    nextUnit: 0,
  };
  await tx.query(
    `INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,'',jsonb_build_object('kind','array','ids',jsonb_build_array($2::text))) ON CONFLICT(path,entry) DO UPDATE SET body=jsonb_set(gateway_warehouse_fragment.body,'{ids}',(gateway_warehouse_fragment.body->'ids') || jsonb_build_array($2::text)),version=gateway_warehouse_fragment.version+1`,
    [path, typeId],
  );
  await tx.query('INSERT INTO gateway_warehouse_fragment(path,entry,body) VALUES($1,$2,$3)', [
    path,
    '/' + typeId,
    JSON.stringify(ty),
  ]);
  await tx.query(
    "INSERT INTO biz_sample(id,code,name,status,owner_id,delivery_mode,extra_data) VALUES($1,$2,'','onsite',$3,'onsite',$4)",
    [id, code, actor.userId, JSON.stringify(extra)],
  );
  await startFlowInstance(
    tx,
    actor,
    { sampleId: id, definitionId: b.definitionId, versionId: t.workflow_version_id },
    true,
  );
  await claimExcelFiles(tx, actor, id, b.node.node_key, b.form, source);
  await executeFlowAction(
    tx,
    actor,
    { sampleId: id, nodeKey: b.node.node_key, expectedVersion: 2, actionType: 'submit', payload: source },
    'excel_import',
  );
  return id;
}
async function commit(tx: Tx, actor: Actor, input: unknown) {
  await requirePermissions(tx, actor, ['sample:import:xlsx']);
  const p = parse(z.object({ jobId: versionKey, commitMode: z.enum(['atomic', 'partial']) }), input);
  const job = (
    await tx.query(
      'SELECT * FROM biz_excel_import_job WHERE id=$1 AND actor_id=$2 AND deleted_at IS NULL FOR UPDATE',
      [p.jobId, actor.userId],
    )
  ).rows[0];
  if (!job) denied();
  if (job.status === 'committed') return { jobId: job.id, status: job.status, ...job.summary };
  const t = await template(tx, job.template_id);
  if (t.version !== job.template_version) conflict();
  const b = await schema(tx, t, job.node_key);
  await requirePermissions(tx, actor, [grant(t.mode)]);
  const rows = (
    await tx.query<{ detail: Detail }>(
      'SELECT detail FROM biz_excel_import_row_log WHERE job_id=$1 ORDER BY row_number',
      [job.id],
    )
  ).rows.map((r) => r.detail);
  if (p.commitMode === 'atomic' && rows.some((r) => r.errors.length))
    fail('INVALID_ROWS', '整批提交须先修正所有错误行', 409);
  let committed = 0;
  for (const row of rows) {
    if (row.errors.length) continue;
    if (p.commitMode === 'partial') await tx.query('SAVEPOINT excel_row');
    try {
      if (t.mode === 'batch_create') row.sampleId = await createSample(tx, actor, t, b, row);
      else {
        await assertSampleAccess(tx, actor, 'sample:import:xlsx', row.sampleId!, 'update');
        await executeFlowAction(
          tx,
          actor,
          {
            sampleId: row.sampleId,
            nodeKey: b.node.node_key,
            expectedVersion: row.expectedVersion,
            actionType: actionFor(t.mode),
            payload: row.payload,
          },
          'excel_import',t.layout==='structured_form'?(t.template_code==='food_bom_form'?'food':'nonfood'):undefined,
        );
      }
      row.status = 'committed';
      committed++;
    } catch (error) {
      if (p.commitMode === 'atomic' || !(error instanceof Error) || !('status' in error)) throw error;
      await tx.query('ROLLBACK TO SAVEPOINT excel_row');
      row.status = 'invalid';
      row.errors.push(String((error as { code?: string }).code ?? 'ROW_INVALID'));
    }
    if (p.commitMode === 'partial') await tx.query('RELEASE SAVEPOINT excel_row');
  }
  await tx.query(
    `UPDATE biz_excel_import_row_log r SET status=v->>'status',detail=v,version=version+1,updated_at=now() FROM jsonb_array_elements($2::jsonb) v WHERE r.job_id=$1 AND r.row_number=(v->>'rowNumber')::int`,
    [job.id, JSON.stringify(rows)],
  );
  const summary = { ...summarize(rows), committed };
  await tx.query(
    "UPDATE biz_excel_import_job SET status='committed',summary=$2,version=version+1,updated_at=now() WHERE id=$1",
    [job.id, JSON.stringify(summary)],
  );
  await tx.query(
    "INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail) VALUES($1,$2,'excel.commitImport',$3,$4)",
    [randomUUID(), actor.userId, job.id, JSON.stringify({ ...summary, mode: p.commitMode })],
  );
  return { jobId: job.id, status: 'committed', ...summary };
}
export async function dispatchExcel(tx: Tx, actor: Actor, action: string, input: unknown, files: ExcelFiles) {
  if (action === 'excel.stageAttachment') return stageExcelFile(tx, actor, input, files.upload);
  if (action === 'excel.listTemplates') {
    const p = parse(z.object({ ...pageShape, includeDisabled: z.boolean().default(false) }), input);
    const access = await loadAccess(tx, actor.userId, actor.clientScope);
    if (
      p.includeDisabled
        ? !access.permissions.includes('workflow:def:manage')
        : !access.permissions.some((k) =>
            ['excel:template:download','sample:export:xlsx', 'sample:import:xlsx', 'workflow:def:manage'].includes(k),
          )
    )
      denied();
    const q = await tx.query(
      `SELECT t.*,layout AS layout_type,
    (SELECT jsonb_agg(c || jsonb_build_object('type',f->>'type') ORDER BY (c->>'col_index')::int)
     FROM jsonb_array_elements(t.columns_json) c JOIN LATERAL (
       SELECT f FROM wf_definition_version v CROSS JOIN LATERAL jsonb_array_elements(v.snapshot->'nodes') n JOIN wf_form_version fv ON fv.id=n->>'form_version_id' CROSS JOIN LATERAL jsonb_array_elements(fv.snapshot->'fields') f
       WHERE v.id=t.workflow_version_id AND n->>'node_key'=t.target_node_key AND f->>'field_key'=c->>'field_key' LIMIT 1) fields ON true) AS columns_json
     FROM biz_excel_template t WHERE workflow_version_id IS NOT NULL AND deleted_at IS NULL AND (enabled OR $1) ORDER BY template_code LIMIT $2 OFFSET $3`,
      [p.includeDisabled, p.pageSize + 1, (p.page - 1) * p.pageSize],
    );
    return { ...p, rows: q.rows.slice(0, p.pageSize), hasMore: q.rows.length > p.pageSize };
  }
  if (['excel.saveTemplate', 'excel.toggleTemplate'].includes(action))
    return manage(tx, actor, action, input);
  if (action === 'excel.commitImport') return commit(tx, actor, input);
  if (action === 'excel.listJobs' || action === 'excel.getJob') {
    await requirePermissions(tx, actor, ['sample:import:xlsx']);
    const p = parse(z.object({ ...pageShape, jobId: versionKey.optional() }), input);
    if (action === 'excel.listJobs') {
      const q = await tx.query(
        'SELECT id,id AS "jobId",template_id,status,summary,created_at FROM biz_excel_import_job WHERE actor_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC,id LIMIT $2 OFFSET $3',
        [actor.userId, p.pageSize + 1, (p.page - 1) * p.pageSize],
      );
      return { ...p, rows: q.rows.slice(0, p.pageSize), hasMore: q.rows.length > p.pageSize };
    }
    const job = (
      await tx.query(
        'SELECT * FROM biz_excel_import_job WHERE actor_id=$1 AND id=$2 AND deleted_at IS NULL',
        [actor.userId, p.jobId],
      )
    ).rows[0];
    if (!job) denied();
    const q = await tx.query<{ detail: Detail }>(
      'SELECT detail FROM biz_excel_import_row_log WHERE job_id=$1 ORDER BY row_number',
      [job.id],
    );
    const t:Template = job.template_snapshot ?? await template(tx,job.template_id,false);
    if (t.version !== job.template_version) fail('TEMPLATE_MISMATCH','模板版本已变更，历史回执无法按原版本复核',409);
    const b = await schema(tx,t,job.node_key,true);
    const ids = q.rows.flatMap(({detail})=>detail.sampleId?[detail.sampleId]:[]);
    const active = await dataset(tx,actor,t,b,ids,'sample:import:xlsx',true);
    const keys = new Map(t.columns_json.map(c=>[c.column_key,c.field_key]));
    const views = q.rows.map(({detail})=>scopedReceiptRow(detail,active.rows.get(String(detail.sampleId))?.visibleKeys,
      t.layout==='structured_form'?bomSide(b)+'_bom_lines':undefined,keys));
    const receipt = await storeFile(files,'receipts',await createReceipt(views));
    const offset=(p.page-1)*p.pageSize;
    return {
      ...p,
      jobId: job.id,
      status: job.status,
      ...job.summary,
      rows: views.slice(offset, offset+p.pageSize).map(display),
      hasMore: views.length > offset+p.pageSize,
      receiptUrl: receipt.url,
    };
  }
  if (files.secret.length < 32) fail('EXCEL_SETUP', '工作簿签名密钥未配置', 409);
  if (action === 'excel.exportTemplate') return exportTemplate(tx, actor, input, files);
  if (action === 'excel.previewImport') return preview(tx, actor, input, files);
  fail('ACTION_UNKNOWN', '未知的 Excel 操作', 400);
}
