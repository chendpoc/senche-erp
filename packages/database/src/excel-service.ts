import { webAction } from '@senche/constants';
import { isEmptyWorkbookValue, visibleFieldKeys } from './projection/workbook.ts';
import { pageWindow, paginate } from './db/query.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext as Tx } from './database.ts';
import { conflict, denied, loadAccess, requirePermissions, type Actor } from './rbac-access.ts';
import {
  computeFieldPatches,
  evaluateFieldPermissions,
  fail,
  versionKey,
  type Values,
} from './flow-fields.ts';
import { listStagedExcelFiles, stageExcelFile } from './excel-files.ts';
import { scopedReceiptRow, visibleDiffs } from './excel-job-views.ts';
import { buildWorkbook, createReceipt, inspectWorkbook, parseImport } from './excel-workbook.ts';
import { recomputeBom } from './excel-layout.ts';
import {
  actionFor,
  display,
  hash,
  limit,
  parse,
  summarize,
  type Detail,
  type ExcelFiles,
  type Template,
} from './excel-shared.ts';
import { manage, nodeFor, schema, template } from './excel-template.ts';
import { bomSide, buyerReferenceValues, dataset, workbook } from './excel-data.ts';
import { commit } from './excel-commit.ts';

export type { ExcelFiles } from './excel-shared.ts';

const fileLimit = 4 * 1024 * 1024;
const pageShape = {
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
};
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
      categoryId: versionKey.optional(),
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
  if (
    t.mode === 'batch_create' &&
    !t.columns_json.some((c) => c.field_key === 'category_id') &&
    !p.categoryId
  )
    fail('CATEGORY_REQUIRED', '请选择样品分类', 400);
  const b = await schema(tx, t, m.target_node_key),
    ids = m.rows.map((r) => r.sampleId).filter((v): v is string => !!v);
  const data = await dataset(tx, actor, t, b, ids, 'sample:import:xlsx'),
    w = workbook(t, b, data, actor, files);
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
  const logs = previewRows(inspected, t, b, data, w, allowedFiles, reusable, {
    categoryId: p.categoryId,
  });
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
export async function dispatchExcel(tx: Tx, actor: Actor, action: string, input: unknown, files: ExcelFiles) {
  if (action === 'excel.stageAttachment') return stageExcelFile(tx, actor, input, files.upload);
  if (action === webAction.excel.listTemplates) {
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
      [p.includeDisabled, ...pageWindow(p.page, p.pageSize)],
    );
    return { ...p, ...paginate(q.rows, p.pageSize) };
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
        [actor.userId, ...pageWindow(p.page, p.pageSize)],
      );
      return { ...p, ...paginate(q.rows, p.pageSize) };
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
  if (action === webAction.excel.exportTemplate) return exportTemplate(tx, actor, input, files);
  if (action === 'excel.previewImport') return preview(tx, actor, input, files);
  fail('ACTION_UNKNOWN', '未知的 Excel 操作', 400);
}

export function previewRows(
  inspected: Awaited<ReturnType<typeof inspectWorkbook>>,
  t: Template,
  b: Awaited<ReturnType<typeof schema>>,
  data: Awaited<ReturnType<typeof dataset>>,
  w: ReturnType<typeof workbook>,
  allowedFiles: Set<string>,
  reusable: Map<string, Set<string>>,
  defaults: { categoryId?: string } = {},
) {
  const parsed = parseImport(inspected, w.spec, w.rows);
  if (!parsed.length || parsed.length > limit) fail('ROW_LIMIT', '导入需包含 1 至 2000 行');
  const seen = new Set<string>(),
    claimed = new Set<string>(),
    logs: Detail[] = [];
  for (const r of parsed) {
    const row: Detail = {
      ...r,
      payload: { ...r.payload },
      field_diffs: [],
      errors: [...r.errors],
      warnings: [...r.warnings],
      status: 'valid',
    };
    if (t.mode === 'batch_create') {
      if (defaults.categoryId && !row.payload.category_id) row.payload.category_id = defaults.categoryId;
      if (!row.payload.buyer_channel && b.form.fields.some(field => field.field_key === 'buyer_channel'))
        row.payload.buyer_channel = 'internal';
    }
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
        if (field.reference && !isEmptyWorkbookValue(v) && !data.references.get(field.reference)?.has(String(v)))
          fail('REFERENCE_INVALID', '引用无效');
        if (['image', 'file'].includes(field.type) && !isEmptyWorkbookValue(v))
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
      ], visibleFieldKeys(b, evaluated.values, data.roleIds));
    } catch (e) {
      if (!row.errors.length) row.errors.push(String((e as { code?: string }).code ?? 'ROW_INVALID'));
      row.payload = {};
      row.status = 'invalid';
    }
    logs.push(row);
  }
  return logs;
}
