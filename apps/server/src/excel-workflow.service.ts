import { deterministicUuid } from '@senche/database/basic-excel-import';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { excelData, planExcelRow, type ExcelContext } from '@senche/database/excel-plan';
import { previewRows } from '@senche/database/excel-service';
import { bindTemplate, validateTemplate } from '@senche/database/excel-template';
import { hash, parse, display, summarize } from '@senche/database/excel-shared';
import { scopedReceiptRow } from '@senche/database/excel-job-views';
import { buildWorkbook, createReceipt, inspectWorkbook } from '@senche/database/excel-workbook';
import { structuredBomLayout } from '@senche/database/excel-layout';
import { conflict, denied } from '@senche/database/rbac-access';
import { uploadFormAttachment } from '@senche/database/flow-attachment';
import { fail, versionKey, projectFields } from '@senche/database/flow-fields';
import type { AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import type { NativeStorage } from './native-storage.js';
import { ExcelService } from './excel.service.js';
import { StageTwoService } from './stage-two.service.js';

@Injectable()
export class ExcelWorkflowService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
    @Inject(StageTwoService) private readonly stage: StageTwoService,
    @Inject(ExcelService) private readonly files: ExcelService,
  ) {}

  async run(
    req: AuthRequest,
    action: string,
    input: Record<string, unknown>,
  ): Promise<{ ok: boolean; data: unknown }> {
    const { workspace, excelSecret } = this.rt;
    const actor = req.principal;
    const call = async <T>(op: string, body: Record<string, unknown>) =>
      (await this.stage.run(req, 'excel.books.' + op, body, undefined, input)).data as T;
    const get = (body: Record<string, unknown>) => call<ExcelContext>('get', body);
    const ok = (data: unknown) => ({ ok: true, data });
    if (action === 'excel.listTemplates') {
      const { page, pageSize, includeDisabled } = parse(
        z.object({
          page: z.number().int().min(1).max(100000).default(1),
          pageSize: z.number().int().min(1).max(200).default(50),
          includeDisabled: z.boolean().default(false),
        }),
        input,
      );
      const rows = await call<unknown[]>('list', {
        limit: pageSize + 1,
        offset: (page - 1) * pageSize,
        includeDisabled,
      });
      return ok({ rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize });
    }
    if (action === 'excel.templatePreview') {
      const { templateId } = parse(z.object({ templateId: versionKey }), input);
      const ctx = await get({ templateId, purpose: 'manage' });
      const t = ctx.t;
      if (t.layout === 'structured_form') {
        const kind = t.template_code === 'food_bom_form' ? ('food' as const) : ('nonfood' as const);
        const layout = structuredBomLayout(kind, 'pricing', false);
        const columnNumber = (letters: string) =>
          [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
        let maxRow = 0,
          maxCol = 0;
        const placed: { r: number; c: number; text: string; input: boolean }[] = [];
        for (const cell of layout.cells) {
          const match = /^([A-Z]+)(\d+)$/.exec(cell.address);
          if (!match) continue;
          const c = columnNumber(match[1]!),
            r = Number(match[2]);
          maxRow = Math.max(maxRow, r);
          maxCol = Math.max(maxCol, c);
          placed.push({ r, c, text: cell.label ?? '', input: Boolean(cell.input) });
        }
        const rows = Array.from({ length: maxRow }, () => Array.from({ length: maxCol }, () => ''));
        const inputs = Array.from({ length: maxRow }, () =>
          Array.from({ length: maxCol }, () => false),
        );
        for (const cell of placed) {
          rows[cell.r - 1]![cell.c - 1] = cell.text;
          inputs[cell.r - 1]![cell.c - 1] = cell.input;
        }
        return ok({
          layout: 'structured_form',
          sheet: layout.name,
          columns: [],
          rows,
          inputs,
          merges: layout.merges ?? [],
        });
      }
      const columns = (t.columns_json ?? []).map((c) => ({
        label: c.header_label,
        editable: c.is_editable,
      }));
      return ok({
        layout: 'list_table',
        sheet: t.source_sheet || '数据填报',
        columns,
        rows: Array.from({ length: 3 }, () => columns.map(() => '')),
        inputs: Array.from({ length: 3 }, () => columns.map((c) => c.editable)),
        merges: [],
      });
    }
    if (action === 'excel.toggleTemplate') {
      return ok(
        await call(
          'toggle',
          parse(
            z.object({
              id: versionKey,
              expectedVersion: z.number().int().positive(),
              enabled: z.boolean(),
            }),
            input,
          ),
        ),
      );
    }
    if (action === 'excel.saveTemplate') {
      const id = parse(versionKey, input.id);
      const ctx = await get({
        templateId: id,
        purpose: 'manage',
        workflowVersion: parse(versionKey, input.workflow_version_id),
      });
      const { t } = ctx;
      if (t.version !== input.expectedVersion) conflict();
      const bytes =
        input.contentBase64 === undefined
          ? undefined
          : this.files.bytes({ contentBase64: input.contentBase64 });
      const labels = new Map<string, string>();
      if (bytes) {
        const { meta, sheet } = await inspectWorkbook(bytes, excelSecret);
        if (
          meta.template_id !== id ||
          meta.template_version !== t.version ||
          meta.workflow_version_id !== input.workflow_version_id ||
          meta.target_node_key !== input.target_node_key ||
          meta.audience !== hash(JSON.stringify([workspace, actor.userId]))
        )
          fail('TEMPLATE_MISMATCH', '请选择本人下载的当前版本模板', 409);
        if (t.layout === 'list_table')
          meta.column_keys.forEach((key, index) => {
            const header = sheet.getCell(1, index + 1).value;
            if (typeof header !== 'string') fail('INVALID_ARGUMENT', '表头须为文字');
            const label = header.replace(/ \*$/, '').trim();
            if (t.columns_json.find((c) => c.column_key === key)?.header_label !== label)
              labels.set(key, label);
          });
      }
      const config = await validateTemplate(
        {
          ...input,
          mode: t.mode,
          layout_type: t.layout,
          template_code: t.template_code,
          columns_json: Array.isArray(input.columns_json)
            ? input.columns_json.map((c) => ({
                ...c,
                header_label: labels.get(c?.column_key) ?? c?.header_label,
              }))
            : input.columns_json,
        },
        async (next) => bindTemplate(next, next.target_node_key, ctx.wf, ctx.forms),
        async () => t,
      );
      if (!bytes) return ok(await call('save', config));
      const source = await this.files.store('sources', bytes);
      return ok(await call('save', { ...config, source }));
    }
    if (action === 'excel.commitImport') {
      const { jobId, commitMode } = parse(
        z.object({ jobId: versionKey, commitMode: z.enum(['atomic', 'partial']) }),
        input,
      );
      const ctx = await get({ jobId, purpose: 'commit' });
      if (ctx.job.status === 'committed')
        return ok({ jobId, status: 'committed', ...ctx.job.summary });
      const d = excelData(ctx, actor, workspace);
      const plans: Record<string, unknown> = {};
      for (const row of ctx.logs) {
        if (row.errors.length) {
          if (commitMode === 'atomic') fail('INVALID_ROWS', '请先修正错误行', 409);
          continue;
        }
        try {
          plans[row.rowNumber] = await planExcelRow(ctx, actor, d, row);
        } catch (e) {
          if (commitMode === 'atomic' || !(e instanceof Error && 'status' in e)) throw e;
          plans[row.rowNumber] = { error: 'code' in e ? e.code : 'ROW_INVALID' };
        }
      }
      return ok(await call('commit', { jobId, stamp: ctx.stamp, mode: commitMode, plans }));
    }
    if (action === 'excel.getJob' && input.templateId === 'buyer_basics_v1') {
      const { fileId } = await call<{ fileId: string }>('download', {
        jobId: parse(versionKey, input.jobId),
      });
      return ok({ receiptUrl: await this.files.url(fileId) });
    }
    if (action === 'excel.stageAttachment') {
      const { templateId, fieldKey, fileName, contentBase64 } = parse(
        z.object({
          templateId: versionKey,
          fieldKey: versionKey,
          fileName: z.string().min(1).max(160),
          contentBase64: z.string().max(2796204),
        }),
        input,
      );
      const ctx = await get({ templateId, purpose: 'attachment' });
      const b = bindTemplate(ctx.t, ctx.nodeKey, ctx.wf, ctx.forms);
      const f = b.form.fields.find((x) => x.field_key === fieldKey);
      const field = projectFields(b.node, b.form, {}, ctx.roles).find(
        (x) => x.field_key === fieldKey,
      );
      if (
        ctx.t.mode !== 'batch_create' ||
        !f ||
        !['image', 'file'].includes(f.type) ||
        !ctx.t.columns_json.some((c) => c.field_key === fieldKey && c.is_editable) ||
        !field ||
        !['fill_once', 'editable', 'supplement_only'].includes(field.permission)
      )
        denied();
      const file = await uploadFormAttachment(
        f.type,
        fileName,
        contentBase64,
        'workflow/import',
        (path, bytes) => this.storage.upload(path, bytes),
      );
      return ok(await call('attachment', { ...file, templateId, fieldKey, stamp: ctx.stamp }));
    }
    if (action === 'excel.exportTemplate') {
      if (
        !actor.permissions.some(
          (p) => p === 'excel:template:download' || p === 'sample:export:xlsx',
        )
      )
        denied();
      const p = parse(
        z.object({
          templateId: versionKey,
          sampleIds: z.array(versionKey).max(2000).default([]),
          nodeKey: versionKey.optional(),
        }),
        input,
      );
      const context = { ...p, purpose: 'export' };
      const ctx = await get(context);
      const { t } = ctx;
      if (
        t.mode !== 'batch_create' &&
        (!p.sampleIds.length || ctx.samples.length !== new Set(p.sampleIds).size)
      )
        denied();
      const { w } = excelData(ctx, actor, workspace);
      const widths: Record<string, number> = {};
      if (ctx.source) {
        const { sheet, meta } = await inspectWorkbook(
          await this.files.read(ctx.source),
          excelSecret,
        );
        if (meta.target_node_key === ctx.nodeKey)
          sheet.columns.forEach((c, i) => {
            const key = t.layout === 'structured_form' ? String(i) : meta.column_keys[i];
            if (key && c.width && c.width >= 5 && c.width <= 100) widths[key] = c.width;
          });
      }
      const fileId = await this.files.store(
        'templates',
        await buildWorkbook(w.spec, w.rows, excelSecret, widths),
      );
      await call('export', {
        context,
        stamp: ctx.stamp,
        purpose: 'template',
        templateId: t.id,
        version: t.version,
        total: w.rows.length,
        fileId,
      });
      return ok({ url: await this.files.url(fileId), fileName: t.name + '.xlsx', expiresIn: 300 });
    }
    const history = action === 'excel.getJob';
    const incoming = history
      ? undefined
      : await this.files.incoming(req, { contentBase64: input.contentBase64 });
    const inspected = incoming
      ? await inspectWorkbook(incoming.bytes, excelSecret).catch(async (error) => {
          await this.files.discard(incoming.original);
          throw error;
        })
      : undefined;
    const m = inspected?.meta;
    const context = m
      ? {
          purpose: 'preview',
          templateId: parse(versionKey, input.templateId),
          nodeKey: m.target_node_key,
          sampleIds: m.rows.flatMap((r) => (r.sampleId ? [r.sampleId] : [])),
        }
      : { purpose: 'receipt', jobId: parse(versionKey, input.jobId) };
    const ctx = await get(context);
    const { t } = ctx;
    if (
      m &&
      (m.template_id !== t.id ||
        m.template_version !== t.version ||
        m.workflow_version_id !== t.workflow_version_id ||
        m.audience !== hash(JSON.stringify([workspace, actor.userId])))
    )
      fail('TEMPLATE_MISMATCH', '模板、账号或版本不匹配', 409);
    let categoryId: string | undefined;
    if (inspected && t.mode === 'batch_create' && !history) {
      categoryId = parse(z.object({ categoryId: versionKey.optional() }), input).categoryId;
      const needsCategory = !t.columns_json.some((c) => c.field_key === 'category_id');
      if (needsCategory && !categoryId) fail('CATEGORY_REQUIRED', '请选择样品分类', 400);
    }
    const { b, w, data, allowed, staged } = excelData(ctx, actor, workspace, history);
    const logs = inspected
      ? previewRows(inspected, t, b, data, w, allowed, staged, { categoryId })
      : ctx.logs;
    const keys = new Map(w.spec.columns.map((c) => [c.column_key, c.field_key]));
    const views = logs.map((r) =>
      scopedReceiptRow(
        r,
        data.rows.get(String(r.sampleId))?.visibleKeys,
        t.layout === 'structured_form' ? w.side + '_bom_lines' : undefined,
        keys,
      ),
    );
    const receipt = await this.files.store('receipts', await createReceipt(views));
    const result = history
      ? { jobId: input.jobId, status: ctx.job.status, ...ctx.job.summary }
      : await call<{ existing?: boolean; jobId: string }>('preview', {
          jobId: deterministicUuid(
            JSON.stringify([
              workspace,
              actor.userId,
              t.id,
              hash(incoming!.bytes),
              typeof input.categoryId === 'string' ? input.categoryId : '',
            ]),
          ),
          context,
          stamp: ctx.stamp,
          original: incoming!.original,
          receipt,
          summary: summarize(logs),
          rows: logs,
        });
    if ('existing' in result && result.existing && incoming) {
      await Promise.all([this.files.discard(incoming.original), this.files.discard(receipt)]);
      return this.run(req, 'excel.getJob', { jobId: result.jobId });
    }
    return ok({
      ...result,
      rows: views.slice(0, 50).map(display),
      hasMore: logs.length > 50,
      receiptUrl: await this.files.url(receipt),
    });
  }
}
