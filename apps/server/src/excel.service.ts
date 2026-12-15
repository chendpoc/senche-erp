import { errorCode } from '@senche/constants';
import { Inject, Injectable } from '@nestjs/common';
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
  private async store(purpose: string, bytes: Buffer, id = randomUUID()) {
    const key =
      'excel/' + hash(this.rt.workspace).slice(0, 16) + '/' + purpose + '/' + id + '.xlsx';
    return this.storage.upload(key, bytes);
  }
  private url(fileId: string) {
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
  async preview(req: AuthRequest, input: unknown) {
    const parsed = previewShape.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    const bytes = Buffer.from(parsed.data.contentBase64, 'base64');
    if (bytes.length > 4 * 1024 * 1024 || bytes.toString('base64') !== parsed.data.contentBase64)
      throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    const { jobId, fileHash, rows, receipt } = await prepareBasicExcelPreview(
      bytes,
      this.rt.workspace,
      req.principal.userId,
      this.rt.excelSecret,
      async (sampleIds) => (await this.stage.run(req, 'excel.templateContext', { sampleIds })).data,
    );
    const receiptFileId = await this.store('receipts', receipt, jobId);
    const reply = await this.stage.run(req, 'excel.previewImport', {
      jobId,
      fileHash,
      receiptFileId,
      rows,
    });
    return {
      ...(reply.data as object),
      ...basicExcelPreviewResult(rows, await this.url(receiptFileId)),
    };
  }

  commit(req: AuthRequest, input: unknown) {
    const parsed = basicExcelCommit.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '导入提交参数无效', 400);
    return this.stage.run(req, 'excel.commitImport', parsed.data);
  }
  async ledger(req: AuthRequest, input: Record<string, unknown>) {
    const reply = await this.stage.run(req, 'excel.ledger', input);
    const data = z
      .object({ rows: z.array(z.record(z.string(), z.unknown())), hasMore: z.boolean() })
      .parse(reply.data);
    return buildLedgerWorkbook(data.rows);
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
