import type { TransactionContext as Tx } from './database.ts';
import { accessibleSampleIds, loadAccess, requirePermissions, type Actor } from './rbac-access.ts';
import { fail, readFieldValues, type Values } from './flow-fields.ts';
import { canWriteWorkbookField, projectWorkbookFields } from './projection/workbook.ts';
import { pricingCategoryRouter, selectionDefinitionId, standardDefinitionId } from './flow-preset.ts';
import { structuredBomLayout } from './excel-layout.ts';
import { grant, hash, limit, type ExcelFiles, type Template } from './excel-shared.ts';
import type { Binding } from './excel-template.ts';

type Row = {
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  values: Values;
  editableKeys: string[];
  visibleKeys: string[];
};
export async function dataset(tx: Tx, actor: Actor, t: Template, b: Binding, ids: string[], filePermission: string, history = false) {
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
  return projectDataset(t, b, samples, roleIds, references, choices, paths, history);
}
export function projectDataset(
  t: Template,
  b: Binding,
  samples: Values[],
  roleIds: string[],
  references: Map<string, Set<string>>,
  choices: Map<string, string[]>,
  paths: Map<string, string[]>,
  history = false,
) {
  const rows = new Map<string, Row>(),
    valuesById = new Map<string, Values>();
  for (const sample of samples) {
    const current = readFieldValues(b.forms, sample);
    if (b.definitionId === selectionDefinitionId && sample.selection_values) {
      const values = sample.selection_values as Record<string, Values>;
      Object.assign(current, b.node.form_version_id?.startsWith('standard-sample-form/')
        ? values.$standard : values[b.node.node_key]);
    }
    if (b.definitionId === standardDefinitionId || b.definitionId === selectionDefinitionId)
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
    const node = history ? b.nodes.get(String(sample.projection_node)) : undefined;
    const form = node?.form_version_id ? b.formsById.get(node.form_version_id) : undefined;
    const projected = projectWorkbookFields(b, t.mode, candidate, roleIds, sample.code,
      node && form ? { node, form } : undefined);
    rows.set(String(sample.id), {
      sampleId: sample.id as string | null,
      sampleCode: sample.code as string | null,
      expectedVersion: sample.version as number | null,
      ...projected,
    });
    valuesById.set(String(sample.id), current);
  }
  return { rows, valuesById, references, choices, roleIds };
}
type Data = Awaited<ReturnType<typeof dataset>>;
export const bomSide = (b: Binding) =>
  b.node.node_key === 'N6A_BUYER_DETAIL' ? ('buyer' as const) : ('pricing' as const);
export function buyerReferenceValues(row: { visibleKeys: string[]; values: Values }): Values {
  if (!row.visibleKeys.includes('buyer_bom_lines')) return {};
  try { return JSON.parse(String(row.values.buyer_bom_lines)) ?? {}; } catch { return {}; }
}
export function workbook(t: Template, b: Binding, data: Data, actor: Actor, files: Pick<ExcelFiles,"workspaceId">) {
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
            is_editable: canWriteWorkbookField(t.mode, b.node.field_permissions[f.field_key] ?? 'hidden'),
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
