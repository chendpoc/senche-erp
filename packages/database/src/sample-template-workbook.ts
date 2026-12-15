import ExcelJS from 'exceljs';
import { z } from 'zod';
import { fail } from './flow-fields.ts';
import { verifyWorkbookArchive } from './excel-workbook-archive.ts';

export const templateSheet = z.object({
  sheetName: z.string().min(1).max(31),
  nodeKey: z.string().min(1),
  formVersionId: z.string().min(1),
  cells: z.array(z.object({
    address: z.string().regex(/^[A-Z]{1,3}[1-9][0-9]{0,3}$/),
    fieldKey: z.string().min(1),
    // Repeating BOM sections use one binding per original template cell.
    rowIndex: z.number().int().nonnegative().optional(),
    columnKey: z.string().min(1).optional(),
  })).min(1),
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
  await workbook.xlsx.load(bytes as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  return workbook;
}

export function checkMapping(workbook: ExcelJS.Workbook, sheets: TemplateSheet[]) {
  const names = new Set<string>();
  for (const sheet of sheets) {
    const ws = workbook.getWorksheet(sheet.sheetName);
    if (!ws || names.has(sheet.sheetName)) fail('INVALID_ARGUMENT', '映射须对应原工作簿中的独立工作表');
    names.add(sheet.sheetName);
    const used = new Set<string>();
    for (const binding of sheet.cells) {
      const cell = ws.getCell(binding.address);
      if (used.has(binding.address) || cell.type === ExcelJS.ValueType.Formula ||
          cell.master.address !== cell.address || (binding.rowIndex === undefined) !== (binding.columnKey === undefined))
        fail('INVALID_ARGUMENT', '映射不能覆盖公式、合并从属单元格或重复地址');
      used.add(binding.address);
    }
  }
}

export async function fillOriginal(bytes: Buffer, mappings: TemplateSheet[], forms: VisibleForm[]) {
  const book = await openOriginal(bytes);
  checkMapping(book, mappings);
  const selected = new Set<string>();
  for (const map of mappings) {
    const form = forms.find(f => f.nodeKey === map.nodeKey && f.formVersionId === map.formVersionId);
    if (!form) continue;
    const ws = book.getWorksheet(map.sheetName)!;
    selected.add(ws.name);
    const fields = new Map(form.fields.map(f => [f.field_key, f]));
    for (const binding of map.cells) {
      const field = fields.get(binding.fieldKey);
      let value = field?.value;
      if (binding.rowIndex !== undefined && binding.columnKey) {
        value = Array.isArray(value) ? value[binding.rowIndex]?.[binding.columnKey] : undefined;
      }
      // Attachment identifiers and previous revisions never become cell content.
      ws.getCell(binding.address).value = field && !['file', 'image'].includes(field.type) &&
        (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') ? value : null;
    }
    ws.eachRow(row => row.eachCell(cell => {
      if (cell.type === ExcelJS.ValueType.Formula) {
        const formula = cell.value as ExcelJS.CellFormulaValue;
        // Excel recalculates from the exported values, never from a source file's cached result.
        const { result: _cached, ...definition } = formula;
        cell.value = definition;
      }
    }));
  }
  if (!selected.size) fail('FORBIDDEN', '没有可导出的表单', 403);
  for (const ws of [...book.worksheets]) {
    if (!selected.has(ws.name)) book.removeWorksheet(ws.id);
  }
  // ExcelJS keeps media at workbook level even after removing its owning sheet.
  const mediaIds = new Set(book.worksheets.flatMap(ws =>
    [ws.getBackgroundImageId(), ...ws.getImages().map(pic => pic.imageId)]
      .filter(id => id != null).map(Number)));
  const media = book.model.media;
  media.forEach((_, index) => { if (!mediaIds.has(index)) delete media[index]; });
  book.definedNames.model = book.definedNames.model.flatMap(name => {
    const ranges = name.ranges.filter(range => {
      const split = range.lastIndexOf('!');
      if (split < 0) return false;
      const sheet = range.slice(0, split).replace(/^'|'$/g, '').replaceAll("''", "'");
      return selected.has(sheet);
    });
    return ranges.length ? [{name:name.name, ranges}] : [];
  });
  book.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await book.xlsx.writeBuffer());
}
