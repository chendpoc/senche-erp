import { errorCode } from '@senche/constants';
import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import COS from 'cos-nodejs-sdk-v5';
import { z } from 'zod';
import { AuthError } from '@senche/warehouse/postgres/auth';
import {
  buildWorkbook,
  createReceipt,
  inspectWorkbook,
  parseImport,
} from '@senche/warehouse/postgres/excel-workbook';
import type {
  ParsedRow,
  WorkbookColumn,
  WorkbookSpec,
} from '@senche/warehouse/postgres/excel-workbook';
import type * as ExcelJS from 'exceljs' with { 'resolution-mode': 'require' };
import { uploadEnvironment } from '../config/env.ts';
import type { AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import { StageTwoService } from './stage-two.service.js';

const require = createRequire(import.meta.url);
const excel = () => require('exceljs') as typeof ExcelJS;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const deterministicUuid = (value: string): `${string}-${string}-${string}-${string}-${string}` => {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
const contextSchema = z.object({
  rows: z.array(
    z.object({
      sampleId: z.string(),
      sampleCode: z.string(),
      expectedVersion: z.number().int().positive(),
      values: z.record(z.string(), z.unknown()),
      editableKeys: z.array(z.string()),
      visibleKeys: z.array(z.string()),
    }),
  ),
  choices: z.object({ supplier_id: z.array(z.string()), category_id: z.array(z.string()) }),
});
type Context = z.infer<typeof contextSchema>;
type Row = ParsedRow & { field_diffs: unknown[]; status: string };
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
const commitShape = z.strictObject({ jobId: z.uuid(), commitMode: z.enum(['atomic', 'partial']) });

export const basicExcelColumns: WorkbookColumn[] = [
  {
    column_key: 'sample_code',
    field_key: 'sample_code',
    header_label: '产品编码',
    is_key_column: true,
    is_editable: false,
    is_required: true,
  },
  {
    column_key: 'name',
    field_key: 'name',
    header_label: '产品名称',
    is_editable: true,
    is_required: true,
    type: 'short_text',
  },
  {
    column_key: 'supplier_id',
    field_key: 'supplier_id',
    header_label: '关联供应商',
    is_editable: true,
    is_required: true,
    type: 'reference',
  },
  {
    column_key: 'category_id',
    field_key: 'category_id',
    header_label: '品类',
    is_editable: true,
    is_required: true,
    type: 'reference',
  },
  {
    column_key: 'product_images',
    field_key: 'product_images',
    header_label: '产品图片',
    is_editable: true,
    type: 'image',
  },
  {
    column_key: 'product_parameters',
    field_key: 'product_parameters',
    header_label: '产品参数',
    is_editable: true,
    type: 'long_text',
  },
  {
    column_key: 'sample_quantity',
    field_key: 'sample_quantity',
    header_label: '样品数量',
    is_editable: true,
    is_required: true,
    type: 'number',
    min: 1,
    max: 100000,
  },
  {
    column_key: 'buyer_quoted_price',
    field_key: 'buyer_quoted_price',
    header_label: '参考价格',
    is_editable: true,
    type: 'decimal',
    min: 0,
    max: 1000000000,
  },
  {
    column_key: 'factory_endorsement',
    field_key: 'factory_endorsement',
    header_label: '工厂背书',
    is_editable: true,
    type: 'long_text',
  },
  {
    column_key: 'factory_credentials',
    field_key: 'factory_credentials',
    header_label: '资质附件',
    is_editable: true,
    type: 'file',
  },
  {
    column_key: 'factory_capacity',
    field_key: 'factory_capacity',
    header_label: '产能',
    is_editable: true,
    type: 'short_text',
  },
  { column_key: 'owner_name', field_key: 'owner_name', header_label: '负责人', is_editable: false },
  {
    column_key: 'remarks',
    field_key: 'remarks',
    header_label: '补充说明',
    is_editable: true,
    type: 'long_text',
  },
  {
    column_key: 'stage_code',
    field_key: 'stage_code',
    header_label: '所处进度',
    is_editable: false,
  },
  {
    column_key: 'courier_info',
    field_key: 'courier_info',
    header_label: '快递信息',
    is_editable: true,
    type: 'short_text',
  },
];

@Injectable()
export class ExcelService {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject(StageTwoService) private readonly stage: StageTwoService,
  ) {}
  private spec(req: AuthRequest, context: Context): WorkbookSpec {
    return {
      template_id: 'buyer_basics_v1',
      template_version: 1,
      workflow_version_id: 'v1',
      target_node_key: 'BASIC',
      mode: 'batch_update',
      layout_type: 'list_table',
      tamper_policy: 'reject_row',
      audience: hash(JSON.stringify([this.rt.workspace, req.principal.userId])),
      columns: basicExcelColumns.map((column) =>
        column.field_key === 'supplier_id' || column.field_key === 'category_id'
          ? { ...column, options: context.choices[column.field_key] }
          : column,
      ),
    };
  }
  private async context(req: AuthRequest, sampleIds: string[]) {
    const reply = await this.stage.run(req, 'excel.templateContext', { sampleIds });
    return contextSchema.parse(reply.data);
  }
  private cos() {
    const config = uploadEnvironment();
    if (!config.success) throw new AuthError(errorCode.unavailable, 'Excel 存储尚未配置', 503);
    const c = config.data;
    return {
      config: c,
      client: new COS({
        SecretId: c.TENCENTCLOUD_SECRETID,
        SecretKey: c.TENCENTCLOUD_SECRETKEY,
        SecurityToken: c.TENCENTCLOUD_SESSIONTOKEN,
      }),
    };
  }
  private async store(purpose: string, bytes: Buffer, id = randomUUID()) {
    const { config, client } = this.cos();
    const key =
      'excel/' + hash(this.rt.workspace).slice(0, 16) + '/' + purpose + '/' + id + '.xlsx';
    await new Promise<void>((resolve, reject) =>
      client.getBucketVersioning(
        { Bucket: config.SENCHE_ATTACHMENT_BUCKET, Region: config.SENCHE_ATTACHMENT_REGION },
        (error, result) => {
          if (error) reject(new AuthError(errorCode.unavailable, 'Excel 存储配置核查失败', 503));
          else if (result.VersioningConfiguration?.Status === 'Enabled')
            reject(new AuthError(errorCode.unavailable, 'Excel 存储桶不得启用版本控制', 503));
          else resolve();
        },
      ),
    );
    await new Promise<void>((resolve, reject) =>
      client.putObject(
        {
          Bucket: config.SENCHE_ATTACHMENT_BUCKET,
          Region: config.SENCHE_ATTACHMENT_REGION,
          Key: key,
          Body: bytes,
          ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          ContentLength: bytes.length,
          Headers: { 'x-cos-forbid-overwrite': 'true' },
        },
        (error) => {
          if (!error || (error.statusCode === 409 && error.code === 'FileAlreadyExists')) resolve();
          else reject(new AuthError(errorCode.unavailable, 'Excel 文件保存失败', 503));
        },
      ),
    );
    return key;
  }
  private url(key: string) {
    const { config, client } = this.cos();
    return new Promise<string>((resolve, reject) =>
      client.getObjectUrl(
        {
          Method: 'GET',
          Protocol: 'https:',
          Bucket: config.SENCHE_ATTACHMENT_BUCKET,
          Region: config.SENCHE_ATTACHMENT_REGION,
          Key: key,
          Sign: true,
          Expires: 300,
        },
        (error, result) =>
          error
            ? reject(new AuthError(errorCode.unavailable, 'Excel 下载地址签发失败', 503))
            : resolve(result.Url),
      ),
    );
  }
  async template(req: AuthRequest, input: unknown) {
    const sampleIds = ids.parse(input);
    const context = await this.context(req, sampleIds);
    if (context.rows.length !== sampleIds.length)
      throw new AuthError(errorCode.forbidden, '部分样品不可导入', 403);
    return buildWorkbook(this.spec(req, context), context.rows, this.rt.excelSecret);
  }
  async preview(req: AuthRequest, input: unknown) {
    const parsed = previewShape.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    const bytes = Buffer.from(parsed.data.contentBase64, 'base64');
    if (bytes.length > 4 * 1024 * 1024 || bytes.toString('base64') !== parsed.data.contentBase64)
      throw new AuthError(errorCode.invalidArgument, 'Excel 文件内容无效', 400);
    const inspected = await inspectWorkbook(bytes, this.rt.excelSecret);
    const sampleIds = inspected.meta.rows
      .map((row) => row.sampleId)
      .filter((value): value is string => Boolean(value));
    const context = await this.context(req, sampleIds);
    const rows: Row[] = parseImport(inspected, this.spec(req, context), context.rows).map((row) => {
      const current = context.rows.find((item) => item.sampleId === row.sampleId);
      return {
        ...row,
        status: row.errors.length ? 'invalid' : 'valid',
        field_diffs: Object.entries(row.payload).map(([field, after]) => ({
          field,
          before: current?.values[field] ?? null,
          after,
        })),
      };
    });
    if (!rows.length) throw new AuthError(errorCode.invalidArgument, '导入需包含至少一行', 400);
    const fileHash = hash(bytes);
    const jobId = deterministicUuid(
      JSON.stringify([this.rt.workspace, req.principal.userId, fileHash]),
    );
    const receipt = await this.store('receipts', await createReceipt(rows), jobId);
    const reply = await this.stage.run(req, 'excel.previewImport', {
      jobId,
      fileHash,
      receiptFileId: receipt,
      rows,
    });
    return {
      ...(reply.data as object),
      receiptUrl: await this.url(receipt),
      rows: rows.slice(0, 50).map((row) => ({
        rowNumber: row.rowNumber,
        status: row.status,
        errors: row.errors,
        warnings: row.warnings,
        field_diffs: row.field_diffs,
      })),
      hasMore: rows.length > 50,
    };
  }
  commit(req: AuthRequest, input: unknown) {
    const parsed = commitShape.safeParse(input);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '导入提交参数无效', 400);
    return this.stage.run(req, 'excel.commitImport', parsed.data);
  }
  async ledger(req: AuthRequest, input: Record<string, unknown>) {
    const reply = await this.stage.run(req, 'excel.ledger', input);
    const data = z
      .object({ rows: z.array(z.record(z.string(), z.unknown())), hasMore: z.boolean() })
      .parse(reply.data);
    const book = new (excel().Workbook)();
    const sheet = book.addWorksheet('样品台账', { views: [{ state: 'frozen', ySplit: 1 }] });
    const fields: [string, string][] = [
      ['productCode', '产品编码'],
      ['name', '产品名称'],
      ['supplier', '工厂名称'],
      ['category', '品类'],
      ['parameters', '产品参数'],
      ['quantity', '样品数量'],
      ['referencePrice', '参考价格'],
      ['factoryEndorsement', '工厂背书'],
      ['capacity', '产能'],
      ['shelf', '货位'],
      ['tags', '标签'],
      ['verificationTag', '核实状态'],
      ['verifiedBy', '核实人'],
      ['verifiedAt', '核实时间'],
      ['originalSubmitter', '原提报人'],
      ['currentOwner', '现负责人'],
      ['inboundOperator', '收样入库经办人'],
      ['status', '所处进度'],
      ['notes', '补充说明'],
    ];
    sheet.addRow(fields.map(([, label]) => label)).font = { bold: true };
    for (const row of data.rows)
      sheet.addRow(
        fields.map(([key]) => {
          const value = row[key];
          return value !== null && typeof value === 'object'
            ? JSON.stringify(value)
            : (value as string | number | boolean | null | undefined);
        }),
      );
    fields.forEach((_, index) => {
      sheet.getColumn(index + 1).width = index < 3 ? 24 : 18;
    });
    return Buffer.from(await book.xlsx.writeBuffer());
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
