import { errorCode } from '@senche/constants';
import { formatUtcDate } from '@senche/utils/calendar';
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import type * as ExcelJS from "exceljs" with {
  "resolution-mode": "require",
};
import { z } from "zod";
import { fail } from "./flow-fields.ts";
import type { Field } from "./flow-fields.ts";
import {
  maxWorkbookBytes,
  verifyWorkbookArchive,
} from "./excel-workbook-archive.ts";

const require = createRequire(import.meta.url);
function library(): typeof ExcelJS {
  try {
    return require("./export/exceljs.cjs");
  } catch (error) {
    if ((error as { code?: string }).code !== "MODULE_NOT_FOUND") throw error;
    return require("exceljs");
  }
}
type Values = Record<string, unknown>;
export interface WorkbookColumn {
  column_key: string;
  field_key: string;
  header_label: string;
  is_key_column?: boolean;
  is_editable: boolean;
  is_required?: boolean;
  type?: Field["type"];
  options?: string[];
  min?: number;
  max?: number;
}
export interface StructuredCell {
  address: string;
  field_key?: string;
  label?: string;
  formula?: string;
  result?: number;
  format?: string;
  style?: object;
}
export interface StructuredLayout {
  cells: StructuredCell[];
  merges?: string[];
  widths?: number[];
  heights?: Record<number, number>;
}
export interface WorkbookSpec {
  template_id: string;
  template_version: number;
  workflow_version_id: string;
  target_node_key: string;
  mode: "batch_create" | "batch_update" | "batch_supplement";
  layout_type: "list_table" | "structured_form";
  audience: string;
  columns: WorkbookColumn[];
  layout?: StructuredLayout;
  capacity?: number;
  tamper_policy?: "ignore_readonly" | "reject_row";
}
export interface WorkbookRow {
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  values: Values;
  editableKeys: string[];
  visibleKeys?: string[];
}
const str = z.string().max(256),
  keys = z.array(str).max(512);
const anchor = z.strictObject({
  rowNumber: z.number().int().positive(),
  sampleId: str.nullable(),
  sampleCode: str.nullable(),
  expectedVersion: z.number().int().positive().nullable(),
  editableKeys: keys,
});
const metaSchema = z.strictObject({
  template_id: str,
  template_version: z.number().int().positive(),
  workflow_version_id: str,
  target_node_key: str,
  mode: z.enum(["batch_create", "batch_update", "batch_supplement"]),
  layout_type: z.enum(["list_table", "structured_form"]),
  audience: str,
  exported_at: z.iso.datetime(),
  column_keys: keys,
  editable_column_keys: keys,
  shape_hash: z.string().length(64),
  capacity: z.number().int().min(1).max(2000),
  rows: z.array(anchor).max(2000),
});
type Meta = z.infer<typeof metaSchema>;
export interface InspectedWorkbook {
  meta: Meta;
  sheet: ExcelJS.Worksheet;
}
export interface ParsedRow {
  sourceValues?: Values;
  rowNumber: number;
  sampleId: string | null;
  sampleCode: string | null;
  expectedVersion: number | null;
  payload: Values;
  readonlyValues: Values;
  cachedResults: Record<string, number>;
  errors: string[];
  warnings: string[];
}
const bad = (msg: string): never => fail("WORKBOOK_INVALID", msg, 400);
function signed(meta: Meta, secret: string) {
  if (typeof secret !== "string" || secret.length < 32)
    fail("EXCEL_SETUP", "工作簿签名密钥未配置", 503);
  return createHmac("sha256", secret)
    .update("senche/excel/v1/")
    .update(JSON.stringify(metaSchema.parse(meta)))
    .digest("hex");
}
const display = (value: unknown): string | number | boolean | null =>
  value == null
    ? null
    : ["string", "number", "boolean"].includes(typeof value)
      ? (value as string | number | boolean)
      : JSON.stringify(value);
function meaningful(v: unknown) {
  return v !== null && v !== undefined && v !== "";
}
const visible = (row: WorkbookRow, f: string) =>
  !row.visibleKeys || row.visibleKeys.includes(f);
const editable = (row: WorkbookRow, c: WorkbookColumn) =>
  c.is_editable &&
  !c.is_key_column &&
  visible(row, c.field_key) &&
  row.editableKeys.includes(c.field_key);
function title(c: WorkbookColumn) {
  return c.header_label + (c.is_required ? " *" : "");
}
function shape(spec: WorkbookSpec, cols: WorkbookColumn[]) {
  const layout = spec.layout;
  const contents = [
    cols.map((c) => [
      c.column_key,
      c.field_key,
      c.header_label,
      !!c.is_key_column,
      !!c.is_editable,
      !!c.is_required,
      c.type ?? "",
    ]),
    layout?.cells.map((c) => [
      c.address,
      c.field_key ?? null,
      c.label ?? null,
      c.formula ?? null,
    ]),
    layout?.merges ?? [],
  ];
  return createHash("sha256").update(JSON.stringify(contents)).digest("hex");
}
function checkedColumns(spec: WorkbookSpec) {
  const { columns } = spec;
  const limit = spec.layout_type === "structured_form" ? 512 : 256;
  if (
    !columns.length ||
    columns.length > limit ||
    new Set(columns.map((c) => c.column_key)).size !== columns.length ||
    new Set(columns.map((c) => c.field_key)).size !== columns.length
  )
    bad("模板列无效");
  if (spec.layout_type === "structured_form" && !spec.layout)
    bad("表单布局不存在");
  return columns;
}
function lock(cell: ExcelJS.Cell, writable: boolean) {
  cell.protection = { locked: !writable };
}
function header(cell: ExcelJS.Cell, writable: boolean) {
  cell.font = { bold: true, color: { argb: "FF19324A" } };
  cell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: writable ? "FFDCF2ED" : "FFE7EBEF" },
  };
  lock(cell, false);
}
function val(c: WorkbookColumn, row: WorkbookRow) {
  return c.is_key_column ? row.sampleCode : row.values[c.field_key];
}
function validation(
  c: WorkbookColumn,
  choices: Map<string, string>,
): ExcelJS.DataValidation | undefined {
  const common = {
    allowBlank: !c.is_required,
    showErrorMessage: true,
    errorStyle: "stop",
    errorTitle: "填写提示",
    error: "请核对选项或数值范围",
  };
  if (choices.has(c.column_key))
    return { ...common, type: "list", formulae: [choices.get(c.column_key)!] };
  if (c.type === "date")
    return {
      ...common,
      type: "date",
      operator: "between",
      formulae: [new Date("1900-01-01Z"), new Date("9999-12-31Z")],
    };
  if (c.type === "decimal" || c.type === "number") {
    const min = c.min ?? -1e15,
      max = c.max ?? 1e15;
    return {
      ...common,
      type: c.type === "number" ? "whole" : "decimal",
      operator: "between",
      formulae: [min, max],
    };
  }
}
function xy(address: string) {
  const m = /^([A-Z]{1,3})([1-9]\d{0,3})$/.exec(address);
  if (!m) return bad("单元格坐标无效");
  const col = [...m[1]].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0),
    row = Number(m[2]);
  if (col > 256 || row > 2001) return bad("单元格超出模板范围");
  return { row, col };
}
function layoutFields(spec: WorkbookSpec) {
  const cells = spec.layout?.cells ?? [];
  if (
    cells.length > 12000 ||
    new Set(cells.map((c) => c.address)).size !== cells.length
  )
    bad("结构化模板区域无效");
  for (const c of cells) {
    xy(c.address);
    if (
      [c.field_key, c.label !== undefined ? true : undefined, c.formula].filter(
        (v) => v !== undefined,
      ).length > 1
    )
      bad("单元格绑定重复");
  }
  return cells;
}
export async function buildWorkbook(
  spec: WorkbookSpec,
  rows: WorkbookRow[],
  secret: string,
  widths?: Record<string, number>,
): Promise<Buffer> {
  const known = checkedColumns(spec);
  if (
    !rows.length ||
    rows.length > 2000 ||
    (spec.layout_type === "structured_form" && rows.length !== 1)
  )
    bad("模板行数不符合配置");
  const cols = known.filter((c) => rows.some((r) => visible(r, c.field_key)));
  const create =
    spec.mode === "batch_create" && spec.layout_type === "list_table";
  const capacity = create ? (spec.capacity ?? 1000) : rows.length;
  if (capacity < 1 || capacity > 2000 || (create && rows.length !== 1))
    bad("新建模板容量无效");
  const workbook = new (library().Workbook)();
  const ws = workbook.addWorksheet("数据填报", {
      views: [{ state: "frozen", ySplit: 1 }],
    }),
    hidden = workbook.addWorksheet("_meta");
  hidden.state = "veryHidden";
  const choices = new Map<string, string>();
  let choiceIndex = 0;
  for (const col of cols) {
    if (!col.options?.length) continue;
    if (col.options.length > 4000 || col.options.some((v) => v.length > 256))
      bad("选项超过工作簿上限");
    const n = choiceIndex++ + 4;
    if (n > 384) bad("选项列过多");
    col.options.forEach((v, i) => (hidden.getCell(i + 1, n).value = v));
    const range =
      "'_meta'!$" +
      hidden.getColumn(n).letter +
      "$1:$" +
      hidden.getColumn(n).letter +
      "$" +
      col.options.length;
    const name = "SENCHE_OPTIONS_" + n;
    workbook.definedNames.add(range, name);
    choices.set(col.column_key, name);
  }
  const anchors = rows.map((row, i) => ({
    rowNumber: spec.layout_type === "structured_form" ? 1 : i + 2,
    sampleId: row.sampleId,
    sampleCode: row.sampleCode,
    expectedVersion: row.expectedVersion,
    editableKeys: cols.filter((c) => editable(row, c)).map((c) => c.field_key),
  }));
  const meta = metaSchema.parse({
    template_id: spec.template_id,
    template_version: spec.template_version,
    workflow_version_id: spec.workflow_version_id,
    target_node_key: spec.target_node_key,
    mode: spec.mode,
    layout_type: spec.layout_type,
    audience: spec.audience,
    exported_at: new Date().toISOString(),
    column_keys: cols.map((c) => c.column_key),
    editable_column_keys: cols
      .filter((c) => rows.some((r) => editable(r, c)))
      .map((c) => c.column_key),
    shape_hash: shape(spec, cols),
    capacity,
    rows: anchors,
  });
  let line = 1;
  for (const [key, v] of Object.entries(meta)) {
    if (key === "rows") continue;
    hidden.getCell(line, 1).value = key;
    hidden.getCell(line++, 2).value = Array.isArray(v) ? JSON.stringify(v) : v;
  }
  for (const row of anchors) {
    hidden.getCell(line, 1).value = "row";
    hidden.getCell(line++, 2).value = JSON.stringify(row);
  }
  hidden.getCell(line, 1).value = "signature";
  hidden.getCell(line, 2).value = signed(meta, secret);
  if (spec.layout_type === "list_table") {
    if (cols.length * capacity > 220000) bad("数据单元格过多");
    for (const [i, c] of cols.entries()) {
      const column = ws.getColumn(i + 1);
      column.width = widths?.[c.column_key] ?? Math.min(42, Math.max(14, c.header_label.length * 2 + 4));
      const h = ws.getCell(1, i + 1);
      h.value = title(c);
      header(
        h,
        rows.some((r) => editable(r, c)),
      );
      const valid = validation(c, choices);
      for (let n = 0; n < capacity; n++) {
        const row = create ? rows[0] : rows[n],
          cell = ws.getCell(n + 2, i + 1);
        const permitted = editable(row, c);
        if (!create && visible(row, c.field_key))
          cell.value = display(val(c, row));
        lock(cell, permitted);
        if (permitted && valid) cell.dataValidation = valid;
        if (c.type === "date") cell.numFmt = "yyyy-mm-dd";
      }
    }
  } else {
    const layout = spec.layout!,
      row = rows[0];
    for (const merge of layout.merges ?? []) {
      const points = merge.split(":");
      if (points.length !== 2) bad("合并区域无效");
      points.forEach(xy);
      ws.mergeCells(merge);
    }
    for (const [i, w] of (layout.widths ?? []).entries())
      ws.getColumn(i + 1).width = w;
    for (const [n, h] of Object.entries(layout.heights ?? {}))
      ws.getRow(Number(n)).height = h;
    const fields = new Map(cols.map((c) => [c.field_key, c]));
    for (const slot of layoutFields(spec)) {
      const cell = ws.getCell(slot.address);
      if (slot.style)
        cell.style = structuredClone(slot.style) as Partial<ExcelJS.Style>;
      if (slot.format) cell.numFmt = slot.format;
      if (slot.formula) {
        cell.value = {
          formula: slot.formula.replace(/^=/, ""),
          ...(Number.isFinite(slot.result) && { result: slot.result }),
        };
        lock(cell, false);
      } else if (slot.label !== undefined) {
        cell.value = slot.label;
        if (slot.style) lock(cell, false);
        else header(cell, false);
      } else if (slot.field_key) {
        const c = fields.get(slot.field_key);
        if (!c) continue;
        cell.value = display(val(c, row));
        lock(cell, editable(row, c));
        if (editable(row, c)) {
          if (!slot.style)
            cell.fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFDCF2ED" },
            };
          const rule = validation(c, choices);
          if (rule) cell.dataValidation = rule;
        }
      }
    }
  }
  if (widths && spec.layout_type === "structured_form")
    ws.columns.forEach((column, i) => {
      if (widths[String(i)]) column.width = widths[String(i)];
    });
  const protection = {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatColumns: true,
    spinCount: 1500,
  };
  await ws.protect(randomBytes(24).toString("hex"), protection);
  await hidden.protect(randomBytes(24).toString("hex"), protection);
  const bytes = Buffer.from(await workbook.xlsx.writeBuffer());
  if (bytes.length > maxWorkbookBytes) bad("工作簿超过文件上限");
  return bytes;
}
export async function inspectWorkbook(
  bytes: Buffer,
  secret: string,
): Promise<InspectedWorkbook> {
  verifyWorkbookArchive(bytes);
  const book = new (library().Workbook)();
  try {
    await book.xlsx.load(
      bytes as unknown as Parameters<typeof book.xlsx.load>[0],
    );
  } catch {
    return bad("无法读取工作簿");
  }
  const [sheet, hidden] = book.worksheets;
  if (
    book.worksheets.length !== 2 ||
    sheet.name !== "数据填报" ||
    hidden.name !== "_meta" ||
    hidden.state !== "veryHidden"
  )
    return bad("模板工作表已被修改");
  const raw: Values = Object.create(null),
    anchors: unknown[] = [];
  let signature = "";
  for (let i = 1; i <= hidden.rowCount; i++) {
    const k = hidden.getCell(i, 1).value,
      v = hidden.getCell(i, 2).value;
    if (k == null && v == null) continue;
    if (
      typeof k !== "string" ||
      (typeof v !== "string" && typeof v !== "number")
    )
      return bad("元数据格式错误");
    if (k === "row") {
      try {
        anchors.push(JSON.parse(String(v)));
      } catch {
        return bad("样品行签名格式错误");
      }
      continue;
    }
    if (k === "signature") {
      if (signature || typeof v !== "string" || !/^[0-9a-f]{64}$/.test(v))
        return bad("签名格式错误");
      signature = v;
      continue;
    }
    if (
      k === "rows" ||
      !Object.hasOwn(metaSchema.shape, k) ||
      Object.hasOwn(raw, k)
    )
      return bad("元数据键无效");
    if (k === "column_keys" || k === "editable_column_keys") {
      try {
        raw[k] = JSON.parse(String(v));
      } catch {
        return bad("列签名格式错误");
      }
    } else raw[k] = v;
  }
  const result = metaSchema.safeParse({ ...raw, rows: anchors });
  if (!result.success || !signature) return bad("缺少有效模板签名");
  if (
    !timingSafeEqual(
      Buffer.from(signature, "hex"),
      Buffer.from(signed(result.data, secret), "hex"),
    )
  )
    fail("SIGNATURE_INVALID", "模板签名无效", 400);
  return { meta: result.data, sheet };
}
function decode(value: ExcelJS.CellValue, c: WorkbookColumn): unknown {
  if (!meaningful(value)) return null;
  if (value instanceof Date) {
    if (c.type !== "date" || !Number.isFinite(value.valueOf())) throw Error();
    return formatUtcDate(value);
  }
  if (typeof value === "object") throw Error();
  if (c.type === "number" || c.type === "decimal") {
    if (
      typeof value !== "number" &&
      (typeof value !== "string" ||
        !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))
    )
      throw Error();
    const n = Number(value);
    if (!Number.isFinite(n)) throw Error();
    return n;
  }
  if (c.type === "multi_select" || c.type === "image" || c.type === "file") {
    if (typeof value === "string" && value.startsWith("[")) {
      const a: unknown = JSON.parse(value);
      if (!Array.isArray(a) || a.some((x) => typeof x !== "string"))
        throw Error();
      return a;
    }
  }
  return value;
}
function matches(a: unknown, b: unknown) {
  return (!meaningful(a) && !meaningful(b)) || isDeepStrictEqual(a, b);
}
// WPS stores repeated native formulas once and references their shared master.
function matchesFormula(
  cell: ExcelJS.Cell,
  expected: string,
  slots: Map<string, StructuredCell>,
) {
  const value = cell.value;
  if (!value || typeof value !== "object") return false;
  if ("formula" in value)
    return (
      value.formula === expected &&
      (!("shareType" in value) || value.shareType === "shared")
    );
  if (!("sharedFormula" in value) || typeof value.sharedFormula !== "string")
    return false;
  const address = value.sharedFormula;
  const expectedMaster = slots.get(address)?.formula?.replace(/^=/, "");
  if (
    !expectedMaster ||
    !/^[A-Z0-9$+*/(),.=:<>% -]+$/.test(expectedMaster.replaceAll('""', ""))
  )
    return false;
  const master = cell.worksheet.getCell(address).value;
  if (
    !master ||
    typeof master !== "object" ||
    !("formula" in master) ||
    master.formula !== expectedMaster ||
    !("shareType" in master) ||
    master.shareType !== "shared" ||
    !("ref" in master) ||
    typeof master.ref !== "string"
  )
    return false;
  const range = /^([A-Z]{1,3}[1-9]\d{0,3}):([A-Z]{1,3}[1-9]\d{0,3})$/.exec(
    master.ref,
  );
  if (!range || range[1] !== address) return false;
  const first = xy(range[1]),
    last = xy(range[2]),
    here = xy(cell.address);
  return (
    here.row >= first.row &&
    here.row <= last.row &&
    here.col >= first.col &&
    here.col <= last.col &&
    cell.formula === expected
  );
}
export function parseImport(
  { meta, sheet }: InspectedWorkbook,
  spec: WorkbookSpec,
  currentRows: WorkbookRow[],
): ParsedRow[] {
  const all = spec.columns;
  const cols = meta.column_keys.map((k) => all.find((c) => c.column_key === k));
  if (
    meta.template_id !== spec.template_id ||
    meta.template_version !== spec.template_version ||
    meta.workflow_version_id !== spec.workflow_version_id ||
    meta.target_node_key !== spec.target_node_key ||
    meta.audience !== spec.audience ||
    meta.layout_type !== spec.layout_type ||
    meta.mode !== spec.mode ||
    cols.some((c) => !c) ||
    shape(spec, cols as WorkbookColumn[]) !== meta.shape_hash
  )
    fail("TEMPLATE_MISMATCH", "模板版本、权限或结构不匹配", 409);
  const columns = cols as WorkbookColumn[],
    lookup = new Map(currentRows.map((r) => [r.sampleId, r]));
  const structured = spec.layout_type === "structured_form",
    creating = !structured && spec.mode === "batch_create";
  const slots = new Map(layoutFields(spec).map((s) => [s.address, s])),
    byField = new Map(columns.map((c) => [c.field_key, c]));
  if (structured) {
    if (
      !isDeepStrictEqual(
        [...(sheet.model.merges ?? [])].sort(),
        [...(spec.layout?.merges ?? [])].sort(),
      )
    )
      fail("READONLY_CELL_TAMPERED", "结构化模板合并区域被修改", 400);
  } else {
    for (const [i, c] of columns.entries())
      if (sheet.getCell(1, i + 1).value !== title(c))
        fail("SHEET_HEADER_CHANGED", "模板表头已修改", 400);
    sheet.eachRow((r, n) =>
      r.eachCell((cell, j) => {
        if (
          meaningful(cell.value) &&
          (j > columns.length || n > meta.capacity + 1)
        )
          fail("SHEET_HEADER_CHANGED", "发现模板范围外的数据", 400);
      }),
    );
  }
  const results: ParsedRow[] = [];
  for (let i = 0; i < meta.capacity; i++) {
    const a = meta.rows[creating ? 0 : i],
      rowNumber = structured ? 1 : i + 2;
    if (!a) return bad("缺少行绑定");
    if (
      creating &&
      !columns.some((_, j) => meaningful(sheet.getCell(rowNumber, j + 1).value))
    )
      continue;
    const live = lookup.get(a.sampleId);
    const r: ParsedRow = {
      rowNumber,
      sampleId: a.sampleId,
      sampleCode: a.sampleCode,
      expectedVersion: a.expectedVersion,
      payload: {},
      readonlyValues: {},
      sourceValues: {},
      cachedResults: {},
      errors: [],
      warnings: [],
    };
    results.push(r);
    if (!live) {
      r.errors.push("SCOPE_OR_NODE_MISMATCH");
      continue;
    }
    if (live.expectedVersion !== a.expectedVersion) {
      r.errors.push(errorCode.conflictVersionMismatch);
      continue;
    }
    const tamper = (col?: WorkbookColumn) => {
      const code = structured
        ? "READONLY_CELL_TAMPERED"
        : errorCode.readonlyColumnTampered;
      const list =
        !structured &&
        spec.tamper_policy === "ignore_readonly" &&
        col &&
        !col.is_key_column
          ? r.warnings
          : r.errors;
      if (!list.includes(code)) list.push(code);
      if (col && visible(live, col.field_key))
        list.push(code + ":" + col.column_key);
    };
    const read = (cell: ExcelJS.Cell, c: WorkbookColumn) => {
      const allowed =
        editable(live, c) &&
        a.editableKeys.includes(c.field_key) &&
        meta.editable_column_keys.includes(c.column_key);
      const shown = visible(live, c.field_key),
        expected = shown && (!creating || allowed) ? val(c, live) : null;
      if (shown) {
        const v = cell.value;
        r.sourceValues![c.field_key] =
          v instanceof Date
            ? formatUtcDate(v)
            : v == null ||
                typeof v === "number" ||
                typeof v === "boolean" ||
                typeof v === "string"
              ? v
              : "[无效单元格]";
      }
      let got: unknown;
      try {
        got = decode(cell.value, c);
      } catch {
        if (!allowed) tamper(c);
        else r.errors.push("INVALID_CELL:" + c.column_key);
        return;
      }
      if (!allowed) {
        if (!matches(got, expected)) tamper(c);
        if (shown && matches(got, expected))
          r.readonlyValues[c.field_key] = got;
      } else if (!matches(got, expected)) r.payload[c.field_key] = got;
    };
    if (!structured)
      columns.forEach((c, j) => read(sheet.getCell(rowNumber, j + 1), c));
    else {
      for (const [addr, slot] of slots) {
        const cell = sheet.getCell(addr);
        if (slot.formula) {
          const v = cell.value;
          if (
            !v ||
            typeof v !== "object" ||
            !("formula" in v || "sharedFormula" in v) ||
            !matchesFormula(cell, slot.formula.replace(/^=/, ""), slots)
          ) {
            tamper();
            continue;
          }
          if (typeof v.result === "number" && Number.isFinite(v.result))
            r.cachedResults[addr] = v.result;
        } else if (slot.label !== undefined) {
          if (cell.value !== slot.label) tamper();
        } else if (slot.field_key && byField.has(slot.field_key))
          read(cell, byField.get(slot.field_key)!);
        else if (meaningful(cell.value)) tamper();
      }
      sheet.eachRow((row) =>
        row.eachCell((cell) => {
          if (cell.isMerged && cell.master.address !== cell.address) return;
          if (!slots.has(cell.address) && meaningful(cell.value)) tamper();
        }),
      );
    }
  }
  return results;
}
export async function createReceipt(
  rows: (ParsedRow & { field_diffs?: unknown[] })[],
): Promise<Buffer> {
  const book = new (library().Workbook)(),
    sheet = book.addWorksheet("校验回执", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
  const fields = [
    ...new Set(
      rows.flatMap((r) =>
        Object.keys(r.sourceValues ?? { ...r.readonlyValues, ...r.payload }),
      ),
    ),
  ];
  const labels = [
    "原始行",
    "样品编码",
    ...fields,
    "校验状态",
    "错误原因",
    "警告",
    "字段变更",
  ];
  sheet.addRow(labels).eachCell((c) => header(c, false));
  for (const r of rows) {
    const values = r.sourceValues ?? { ...r.readonlyValues, ...r.payload };
    sheet.addRow([
      r.rowNumber,
      r.sampleCode,
      ...fields.map((k) => display(values[k])),
      r.errors.length ? "未通过" : "通过",
      r.errors.join(" / "),
      r.warnings.join(" / "),
      JSON.stringify(r.field_diffs ?? []).slice(0, 32767),
    ]);
  }
  labels.forEach((_, i) => {
    sheet.getColumn(i + 1).width = i < 2 ? 18 : 30;
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}

export { verifyWorkbookArchive };
