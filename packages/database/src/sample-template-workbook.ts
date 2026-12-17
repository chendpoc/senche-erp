import ExcelJS from "exceljs";
import { z } from "zod";
import { fail } from "./flow-fields.ts";
import { verifyWorkbookArchive } from "./excel-workbook-archive.ts";

export const templateSheet = z.object({
  sheetName: z.string().min(1).max(31),
  nodeKey: z.string().min(1),
  formVersionId: z.string().min(1),
  categoryFamily: z.enum(["food", "nonfood"]).optional(),
  cells: z
    .array(
      z.object({
        address: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,3}$/),
        fieldKey: z.string().min(1),
        nodeKey: z.string().min(1).optional(),
        formVersionId: z.string().min(1).optional(),
        // Repeating BOM sections use one binding per original template cell.
        rowIndex: z.number().int().nonnegative().optional(),
        columnKey: z.string().min(1).optional(),
      }),
    )
    .min(1),
});
export type TemplateSheet = z.infer<typeof templateSheet>;
export interface VisibleForm {
  nodeKey: string;
  formVersionId: string;
  fields: { field_key: string; type: string; value?: unknown }[];
}

export async function openOriginal(bytes: Buffer) {
  verifyWorkbookArchive(bytes);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    bytes as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );
  return workbook;
}

export function checkMapping(
  workbook: ExcelJS.Workbook,
  sheets: TemplateSheet[],
) {
  const names = new Set<string>();
  for (const sheet of sheets) {
    const ws = workbook.getWorksheet(sheet.sheetName);
    if (!ws || names.has(sheet.sheetName))
      fail("INVALID_ARGUMENT", "映射须对应原工作簿中的独立工作表");
    names.add(sheet.sheetName);
    const used = new Set<string>();
    for (const binding of sheet.cells) {
      const cell = ws.getCell(binding.address);
      if (
        used.has(binding.address) ||
        cell.type === ExcelJS.ValueType.Formula ||
        cell.master.address !== cell.address ||
        (binding.rowIndex !== undefined && binding.columnKey === undefined) ||
        (binding.nodeKey === undefined) !==
          (binding.formVersionId === undefined)
      )
        fail("INVALID_ARGUMENT", "映射不能覆盖公式、合并从属单元格或重复地址");
      used.add(binding.address);
    }
  }
}

export function hasVisibleForm(map: TemplateSheet, forms: VisibleForm[]) {
  return [map, ...map.cells.filter((c) => c.nodeKey)].some((b) =>
    forms.some(
      (f) => f.nodeKey === b.nodeKey && f.formVersionId === b.formVersionId,
    ),
  );
}

export async function fillOriginal(
  bytes: Buffer,
  mappings: TemplateSheet[],
  forms: VisibleForm[],
) {
  const book = await openOriginal(bytes);
  checkMapping(book, mappings);
  const selected = new Set<string>();
  for (const map of mappings) {
    if (!hasVisibleForm(map, forms)) continue;
    const ws = book.getWorksheet(map.sheetName)!;
    selected.add(ws.name);
    for (const binding of map.cells) {
      const form = forms.find(
        (f) =>
          f.nodeKey === (binding.nodeKey ?? map.nodeKey) &&
          f.formVersionId === (binding.formVersionId ?? map.formVersionId),
      );
      const field = form?.fields.find((f) => f.field_key === binding.fieldKey);
      let value = field?.value;
      if (binding.columnKey) {
        if (typeof value === "string") {
          try {
            value = JSON.parse(value);
          } catch {
            value = undefined;
          }
        }
        if (binding.rowIndex !== undefined)
          value = Array.isArray(value) ? value[binding.rowIndex] : undefined;
        value =
          value &&
          typeof value === "object" &&
          Object.hasOwn(value, binding.columnKey)
            ? (value as Record<string, unknown>)[binding.columnKey]
            : undefined;
      }
      // Attachment identifiers and previous revisions never become cell content.
      const target = ws.getCell(binding.address);
      // A mapped source cell can have notes about its old value.
      if (target.note) target.note = "";
      target.value =
        field &&
        !["file", "image"].includes(field.type) &&
        (typeof value === "string" ||
          typeof value === "number" ||
          typeof value === "boolean")
          ? value
          : null;
    }
    ws.eachRow((row) =>
      row.eachCell((cell) => {
        if (cell.type === ExcelJS.ValueType.Formula) {
          const formula = cell.value as ExcelJS.CellFormulaValue;
          // Excel recalculates from the exported values, never from a source file's cached result.
          const definition = { ...formula };
          delete definition.result;
          cell.value = definition;
        }
      }),
    );
  }
  if (!selected.size) fail("FORBIDDEN", "没有可导出的表单", 403);
  for (const ws of [...book.worksheets]) {
    if (!selected.has(ws.name)) book.removeWorksheet(ws.id);
  }
  // ExcelJS keeps media at workbook level even after removing its owning sheet.
  const mediaIds = new Set(
    book.worksheets.flatMap((ws) =>
      [ws.getBackgroundImageId(), ...ws.getImages().map((pic) => pic.imageId)]
        .filter((id) => id != null)
        .map(Number),
    ),
  );
  const media = book.model.media;
  media.forEach((_, index) => {
    if (!mediaIds.has(index)) delete media[index];
  });
  book.definedNames.model = book.definedNames.model.flatMap((name) => {
    const ranges = name.ranges.filter((range) => {
      const split = range.lastIndexOf("!");
      if (split < 0) return false;
      const sheet = range
        .slice(0, split)
        .replace(/^'|'$/g, "")
        .replaceAll("''", "'");
      return selected.has(sheet);
    });
    return ranges.length ? [{ name: name.name, ranges }] : [];
  });
  book.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await book.xlsx.writeBuffer());
}
