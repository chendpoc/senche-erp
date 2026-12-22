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

const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export const deterministicUuid = (
  value: string,
): `${string}-${string}-${string}-${string}-${string}` => {
  const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};
export const basicExcelContext = z.object({
  revision: z.number().int().positive().optional(),
  additional: z
    .array(
      z.object({
        key: z.string(),
        label: z.string(),
        group: z.string(),
        type: z.enum(["text", "date", "number", "select"]),
        options: z.record(z.string(), z.string()).optional(),
      }),
    )
    .optional(),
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
    workflow_version_id: context.revision
      ? "dossier-" + context.revision
      : "v1",
    target_node_key: "BASIC",
    mode: "batch_update",
    layout_type: "list_table",
    tamper_policy: "reject_row",
    audience: hash(JSON.stringify([workspace, actorId])),
    columns: [
      ...basicExcelColumns.map((column) =>
        column.field_key === "supplier_id" || column.field_key === "category_id"
          ? { ...column, options: context.choices[column.field_key] }
          : column,
      ),
      ...(context.additional ?? []).map((f): WorkbookColumn => ({
        field_key: "attr_" + f.key,
        column_key: "attr_" + f.key,
        header_label:
          (
            {
              basic: "样品",
              qualification: "工厂",
              pricing: "核价",
              quality: "品控",
              factory: "验厂",
              product: "设计",
              logistics: "仓配",
              order: "下单",
            } as Record<string, string>
          )[f.group] +
          " · " +
          f.label,
        type:
          f.type === "number"
            ? "decimal"
            : f.type === "date"
              ? "date"
              : f.type === "select"
                ? "reference"
                : "long_text",
        ...(f.options ? { options: Object.values(f.options) } : {}),
        is_editable: true,
      })),
    ],
  };
}

export async function prepareBasicExcelPreview(
  bytes: Buffer,
  workspace: string,
  actorId: string,
  secret: string,
  loadContext: (sampleIds: string[]) => Promise<unknown>,
  jobScope: readonly string[] = [],
) {
  const inspected = await inspectWorkbook(bytes, secret);
  const sampleIds = inspected.meta.rows
    .map((row) => row.sampleId)
    .filter((value): value is string => Boolean(value));
  const context = basicExcelContext.parse(await loadContext(sampleIds));
  const spec = basicExcelSpec(workspace, actorId, context);
  const labels = new Map(
    spec.columns.map((c) => [c.field_key, c.header_label]),
  );
  const rows: Row[] = parseImport(inspected, spec, context.rows).map((row) => {
    for (const f of context.additional ?? []) {
      const key = "attr_" + f.key;
      const cell = row.payload[key];
      if (cell == null || cell === "") continue;
      if (f.options) {
        const matches = Object.entries(f.options).filter(
          ([, label]) => label === cell,
        );
        if (matches.length !== 1) row.errors.push("选项无效或重复：" + f.label);
        else row.payload[key] = matches[0][0];
      } else if (f.type === "number" && Number(cell) < 0)
        row.errors.push("数值不能小于零：" + f.label);
    }
    const current = context.rows.find((item) => item.sampleId === row.sampleId);
    return {
      ...row,
      ...(context.revision ? { dossierRevision: context.revision } : {}),
      status: row.errors.length ? "invalid" : "valid",
      field_diffs: Object.entries(row.payload).map(([field, after]) => ({
        field: context.revision ? (labels.get(field) ?? field) : field,
        before: current?.values[field] ?? null,
        after:
          context.additional?.find((f) => "attr_" + f.key === field)?.options?.[
            String(after)
          ] ?? after,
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

export function basicExcelPreviewResult(rows: Row[], receiptUrl: string) {
  return {
    receiptUrl,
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

export function basicExcelReceiptPath(workspace: string, jobId: string) {
  return (
    "excel/" + hash(workspace).slice(0, 16) + "/receipts/" + jobId + ".xlsx"
  );
}
