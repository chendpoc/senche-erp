import { createHash } from "node:crypto";
import { errorCode } from "@senche/constants";
import { z } from "zod";
import { AuthError } from "./auth.ts";
import {
  createReceipt,
  inspectWorkbook,
  parseImport,
} from "./excel-workbook.ts";
import type {
  ParsedRow,
  WorkbookColumn,
  WorkbookSpec,
} from "./excel-workbook.ts";
import { maxWorkbookBytes } from "./excel-workbook-archive.ts";

const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
const deterministicUuid = (
  value: string,
): `${string}-${string}-${string}-${string}-${string}` => {
  const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
export const basicExcelContext = z.object({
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
  choices: z.object({
    supplier_id: z.array(z.string()),
    category_id: z.array(z.string()),
  }),
});
type Context = z.infer<typeof basicExcelContext>;
type Row = ParsedRow & { field_diffs: unknown[]; status: string };
const previewShape = z.strictObject({
  contentBase64: z
    .string()
    .min(4)
    .max(Math.ceil(maxWorkbookBytes / 3) * 4)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
export const basicExcelCommit = z.strictObject({
  jobId: z.uuid(),
  commitMode: z.enum(["atomic", "partial"]),
});

export const basicExcelColumns: WorkbookColumn[] = [
  {
    column_key: "sample_code",
    field_key: "sample_code",
    header_label: "产品编码",
    is_key_column: true,
    is_editable: false,
    is_required: true,
  },
  {
    column_key: "name",
    field_key: "name",
    header_label: "产品名称",
    is_editable: true,
    is_required: true,
    type: "short_text",
  },
  {
    column_key: "supplier_id",
    field_key: "supplier_id",
    header_label: "关联供应商",
    is_editable: true,
    is_required: true,
    type: "reference",
  },
  {
    column_key: "category_id",
    field_key: "category_id",
    header_label: "品类",
    is_editable: true,
    is_required: true,
    type: "reference",
  },
  {
    column_key: "product_images",
    field_key: "product_images",
    header_label: "产品图片",
    is_editable: true,
    type: "image",
  },
  {
    column_key: "product_parameters",
    field_key: "product_parameters",
    header_label: "产品参数",
    is_editable: true,
    type: "long_text",
  },
  {
    column_key: "sample_quantity",
    field_key: "sample_quantity",
    header_label: "样品数量",
    is_editable: true,
    is_required: true,
    type: "number",
    min: 1,
    max: 100000,
  },
  {
    column_key: "buyer_quoted_price",
    field_key: "buyer_quoted_price",
    header_label: "参考价格",
    is_editable: true,
    type: "decimal",
    min: 0,
    max: 1000000000,
  },
  {
    column_key: "factory_endorsement",
    field_key: "factory_endorsement",
    header_label: "工厂背书",
    is_editable: true,
    type: "long_text",
  },
  {
    column_key: "factory_credentials",
    field_key: "factory_credentials",
    header_label: "资质附件",
    is_editable: true,
    type: "file",
  },
  {
    column_key: "factory_capacity",
    field_key: "factory_capacity",
    header_label: "产能",
    is_editable: true,
    type: "short_text",
  },
  {
    column_key: "owner_name",
    field_key: "owner_name",
    header_label: "负责人",
    is_editable: false,
  },
  {
    column_key: "remarks",
    field_key: "remarks",
    header_label: "补充说明",
    is_editable: true,
    type: "long_text",
  },
  {
    column_key: "stage_code",
    field_key: "stage_code",
    header_label: "所处进度",
    is_editable: false,
  },
  {
    column_key: "courier_info",
    field_key: "courier_info",
    header_label: "快递信息",
    is_editable: true,
    type: "short_text",
  },
];

export function basicExcelSpec(
  workspace: string,
  actorId: string,
  context: Context,
): WorkbookSpec {
  return {
    template_id: "buyer_basics_v1",
    template_version: 1,
    workflow_version_id: "v1",
    target_node_key: "BASIC",
    mode: "batch_update",
    layout_type: "list_table",
    tamper_policy: "reject_row",
    audience: hash(JSON.stringify([workspace, actorId])),
    columns: basicExcelColumns.map((column) =>
      column.field_key === "supplier_id" || column.field_key === "category_id"
        ? { ...column, options: context.choices[column.field_key] }
        : column,
    ),
  };
}

export async function prepareBasicExcelPreview(
  input: unknown,
  workspace: string,
  actorId: string,
  secret: string,
  loadContext: (sampleIds: string[]) => Promise<unknown>,
  jobScope: readonly string[] = [],
) {
  const parsed = previewShape.safeParse(input);
  if (!parsed.success)
    throw new AuthError(errorCode.invalidArgument, "Excel 文件内容无效", 400);
  const bytes = Buffer.from(parsed.data.contentBase64, "base64");
  if (bytes.length > maxWorkbookBytes || bytes.toString("base64") !== parsed.data.contentBase64)
    throw new AuthError(errorCode.invalidArgument, "Excel 文件内容无效", 400);
  const inspected = await inspectWorkbook(bytes, secret);
  const sampleIds = inspected.meta.rows
    .map((row) => row.sampleId)
    .filter((value): value is string => Boolean(value));
  const context = basicExcelContext.parse(await loadContext(sampleIds));
  const rows: Row[] = parseImport(
    inspected,
    basicExcelSpec(workspace, actorId, context),
    context.rows,
  ).map((row) => {
    const current = context.rows.find((item) => item.sampleId === row.sampleId);
    return {
      ...row,
      status: row.errors.length ? "invalid" : "valid",
      field_diffs: Object.entries(row.payload).map(([field, after]) => ({
        field,
        before: current?.values[field] ?? null,
        after,
      })),
    };
  });
  if (!rows.length)
    throw new AuthError(errorCode.invalidArgument, "导入需包含至少一行", 400);
  const fileHash = hash(bytes);
  const jobId = deterministicUuid(
    JSON.stringify([...jobScope, workspace, actorId, fileHash]),
  );
  return { jobId, fileHash, rows, receipt: await createReceipt(rows) };
}

// Leave room for the action envelope on the mini-program's 1 MB response path.
export const miniExcelPreviewBytes = 512 * 1024;

export function basicExcelPreviewResult(
  rows: Row[],
  receiptUrl: string,
  maxRowsBytes = Infinity,
) {
  const page = [];
  let pageBytes = 2;
  for (const row of rows.slice(0, 50)) {
    const item = {
      rowNumber: row.rowNumber,
      status: row.status,
      errors: row.errors,
      warnings: row.warnings,
      field_diffs: row.field_diffs,
    };
    pageBytes += Buffer.byteLength(JSON.stringify(item)) + 1;
    if (pageBytes > maxRowsBytes) break;
    page.push(item);
  }
  return { receiptUrl, rows: page, hasMore: rows.length > page.length };
}

export function basicExcelReceiptPath(workspace: string, jobId: string) {
  return (
    "excel/" + hash(workspace).slice(0, 16) + "/receipts/" + jobId + ".xlsx"
  );
}
