import { errorCode, permissionCode } from '@senche/constants';
import { Inject, Injectable, StreamableFile } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { AuthError } from '@senche/database/auth';
import { buildWorkbook } from '@senche/database/excel-workbook';
import {
  basicExcelCommit,
  basicExcelContext,
  basicExcelPreviewResult,
  basicExcelSpec,
  prepareBasicExcelPreview,
} from '@senche/database/basic-excel-import';
import type * as ExcelJS from 'exceljs' with { 'resolution-mode': 'require' };
import { buildLedgerWorkbook } from '@senche/database/excel-ledger';
import type { NativeStorage } from './native-storage.js';
import type { AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import type { SampleWorkflowService } from './sample-workflow.service.js';
import { archiveName, buildArchive, type ArchiveRow } from './sample-archive.js';
import { StageTwoService } from './stage-two.service.js';

const require = createRequire(import.meta.url);
const excel = () => require('exceljs') as typeof ExcelJS;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const ids = z
  .array(z.string().trim().min(1).max(160))
  .min(1)
  .max(2000)
  .refine((values) => new Set(values).size === values.length);
const previewShape = z.strictObject({
  contentBase64: z
    .string()
    .min(4)
    .max(Math.ceil((4 * 1024 * 1024) / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});

export { basicExcelColumns } from '@senche/database/basic-excel-import';

@Injectable()
export class ExcelService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject(StageTwoService) private readonly stage: StageTwoService,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}
  private async context(req: AuthRequest, sampleIds: string[]) {
    const reply = await this.stage.run(req, 'excel.templateContext', { sampleIds });
    return basicExcelContext.parse(reply.data);
  }
  async store(purpose: string, bytes: Buffer, id = randomUUID(), extension = 'xlsx') {
    const key =
      'excel/' + hash(this.rt.workspace).slice(0, 16) + '/' + purpose + '/' + id + '.' + extension;
    return this.storage.upload(key, bytes);
  }
  url(fileId: string) {
    return this.storage.temporaryUrl(fileId, 300);
  }
  history(req: AuthRequest) {
    return this.stage.run(req, 'excel.history.list', {});
  }
  async template(req: AuthRequest, input: unknown) {
    const sampleIds = ids.parse(input);
    const context = await this.context(req, sampleIds);
    if (context.rows.length !== sampleIds.length)
      throw new AuthError(errorCode.forbidden, '部分样品不可导入', 403);
    return buildWorkbook(
      basicExcelSpec(this.rt.workspace, req.principal.userId, context),
      context.rows,
      this.rt.excelSecret,
    );
  }
  async read(fileId: string) {
    if (!this.storage.read) throw new AuthError(errorCode.unavailable, '文件读取失败', 503);
    return this.storage.read(fileId);
  }
  bytes(input: unknown) {
    const parsed = previewShape.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    const bytes = Buffer.from(parsed.data.contentBase64, 'base64');
    if (bytes.length > 4 * 1024 * 1024 || bytes.toString('base64') !== parsed.data.contentBase64)
      throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    return bytes;
  }
  async incoming(req: AuthRequest, input: unknown) {
    if (!req.principal.permissions.includes(permissionCode.sampleImportXlsx))
      throw new AuthError(errorCode.forbidden, '没有导入权限', 403);
    const original = await this.store('imports', this.bytes(input));
    try {
      return { original, bytes: await this.read(original) };
    } catch (error) {
      await this.discard(original);
      throw error;
    }
  }
  async discard(id: string) {
    await this.storage.remove(id).catch(() => undefined);
  }
  async preview(req: AuthRequest, input: unknown) {
    const { original, bytes } = await this.incoming(req, input);
    const { jobId, fileHash, rows, receipt } = await prepareBasicExcelPreview(
      bytes,
      this.rt.workspace,
      req.principal.userId,
      this.rt.excelSecret,
      async (sampleIds) => (await this.stage.run(req, 'excel.templateContext', { sampleIds })).data,
    ).catch(async (error) => {
      await this.discard(original);
      throw error;
    });
    const receiptFileId = await this.store('receipts', receipt, jobId);
    const reply = await this.stage.run(
      req,
      'excel.books.preview',
      {
        templateId: 'buyer_basics_v1',
        jobId,
        original,
        receipt: receiptFileId,
        preview: { jobId, fileHash, receiptFileId, rows },
      },
      undefined,
      { fileHash },
    );
    return {
      ...(reply.data as { jobId: string }),
      ...basicExcelPreviewResult(rows, await this.url(receiptFileId)),
    };
  }

  commit(req: AuthRequest, input: unknown) {
    const parsed = basicExcelCommit.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '导入提交参数无效', 400);
    return this.stage.run(req, 'excel.commitImport', parsed.data);
  }
  async archive(
    req: AuthRequest,
    samples: SampleWorkflowService,
    format: 'xlsx' | 'zip',
    filters: Record<string, unknown>,
  ) {
    if (!req.principal.permissions.includes(permissionCode.sampleExportXlsx))
      throw new AuthError(errorCode.forbidden, '没有导出权限', 403);
    const { data } = await samples.dossier(req, '_', { ...filters, op: 'list', view: 'export' });
    const { rows, total } = data as { rows: ArchiveRow[]; total: number };
    if (total > 5000)
      throw new AuthError(errorCode.invalidArgument, '超过 5000 件，请缩小筛选范围', 400);
    if (!rows?.length || rows.length !== total)
      throw new AuthError(errorCode.invalidArgument, '没有可导出的样品，请刷新列表', 400);
    const bytes = await buildArchive(rows, format, this.storage, this.rt.origin);
    const fileId = await this.store('ledger', bytes, randomUUID(), format);
    await this.stage.run(req, 'excel.books.export', { purpose: 'ledger', fileId, total });
    return new StreamableFile(bytes, {
      type:
        format === 'zip'
          ? 'application/zip'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition:
        "attachment; filename*=UTF-8''" +
        encodeURIComponent(archiveName(rows, format)).replaceAll("'", '%27'),
      length: bytes.length,
    });
  }
  async cloudExport(req: AuthRequest, kind: 'template' | 'ledger', input: Record<string, unknown>) {
    const template = kind === 'template';
    const rows = template ? [] : await this.ledgerRows(req, input, 'excel.books.ledger');
    const bytes = template
      ? await this.template(req, input.sampleIds)
      : await buildLedgerWorkbook(rows);
    const fileId = await this.store(kind, bytes);
    await this.stage.run(req, 'excel.books.export', {
      purpose: kind,
      fileId,
      ...(template
        ? { templateId: 'buyer_basics_v1', version: 1, total: ids.parse(input.sampleIds).length }
        : { total: rows.length }),
    });
    return {
      ok: true,
      data: { url: await this.url(fileId), fileName: template ? '基础台账.xlsx' : '样品台账.xlsx' },
    };
  }
  async ledger(req: AuthRequest, input: Record<string, unknown>) {
    return buildLedgerWorkbook(await this.ledgerRows(req, input, 'excel.ledger'));
  }
  private async ledgerRows(req: AuthRequest, input: Record<string, unknown>, operation: string) {
    if (!req.principal.permissions.includes(permissionCode.sampleExportXlsx))
      throw new AuthError(errorCode.forbidden, '没有导出权限', 403);
    const reply = await this.stage.run(req, operation, input);
    const data = z
      .object({ rows: z.array(z.record(z.string(), z.unknown())), hasMore: z.boolean() })
      .parse(reply.data);
    return data.rows;
  }
  async audit(req: AuthRequest, input: Record<string, unknown>) {
    const reply = await this.stage.run(req, 'audit.export', input);
    const data = z.object({ rows: z.array(z.record(z.string(), z.unknown())) }).parse(reply.data);
    const book = new (excel().Workbook)();
    const sheet = book.addWorksheet('审计日志', { views: [{ state: 'frozen', ySplit: 1 }] });
    sheet.addRow(['时间', '操作人', '操作人工号', '动作', '对象', '详情']).font = { bold: true };
    for (const row of data.rows)
      sheet.addRow([
        row.createdAt,
        row.actorName,
        row.actorId,
        row.action,
        row.objectId,
        JSON.stringify(row.detail ?? {}),
      ]);
    [24, 20, 36, 32, 40, 80].forEach((width, index) => {
      sheet.getColumn(index + 1).width = width;
    });
    return Buffer.from(await book.xlsx.writeBuffer());
  }
}
