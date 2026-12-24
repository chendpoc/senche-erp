import ExcelJS from 'exceljs';
import { verifyWorkbookArchive } from '@senche/database/excel-workbook';

type Value = string | number | Date | boolean | null;
type Table = { title: string; rows: Value[][] };
export type Bom = {
  tables: Table[];
  total?: number;
  quote?: number;
  minimum?: number;
  notice?: string;
};

function displayed(cell: ExcelJS.Cell): Value {
  if (cell.type === ExcelJS.ValueType.Merge) return null;
  const value = cell.value;
  if (value == null || typeof value !== 'object' || value instanceof Date) return value ?? null;
  if ('formula' in value || 'sharedFormula' in value) {
    const v = value.result;
    if (v == null) return '请查看原表公式';
    return typeof v === 'object' && !(v instanceof Date) ? v.error : v;
  }
  return cell.text;
}
export async function readBom(bytes: Buffer): Promise<Bom> {
  const fallback = { tables: [], notice: '此报价表无法完整预览，请打开 BOM 原件' };
  try {
    verifyWorkbookArchive(bytes);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(bytes).buffer);
    const tables: Table[] = [];
    let count = 0;
    for (const sheet of book.worksheets) {
      if (sheet.state !== 'visible') continue;
      const rows: Value[][] = [];
      sheet.eachRow((row) => {
        if (row.hidden) return;
        const cells: Value[] = [];
        row.eachCell((c, j) => {
          if (sheet.getColumn(j).hidden) return;
          if (++count > 10000 || j > 64) throw Error('limit');
          cells[j - 1] = displayed(c);
        });
        if (cells.some((x) => x != null)) rows.push(cells);
      });
      if (rows.length) tables.push({ title: sheet.name, rows });
    }
    if (!tables.length) return fallback;
    const materials = tables.find((t) => t.title === '物料报价')?.rows;
    const pack = tables.find((t) => t.title === '包装交付')?.rows;
    const bom: Bom = { tables };
    if (
      materials?.[1]?.join('|') === '物料名称|单位|用量|单价（元）|金额（元）' &&
      materials.length > 2 &&
      materials[0].filter((x) => x != null).length === 1 &&
      materials
        .slice(2)
        .every(
          (a) =>
            a.length === 5 &&
            typeof a[0] === 'string' &&
            typeof a[4] === 'number' &&
            typeof a[2] === 'number' &&
            typeof a[3] === 'number',
        )
    ) {
      bom.total = materials.slice(2).reduce((sum, a) => sum + Number(a[4]), 0);
    }
    if (
      pack?.[1]?.join('|') === '规格|装箱数|起订量|交期（天）|含税报价（元）' &&
      pack.length === 3 &&
      pack[0].filter((x) => x != null).length === 1 &&
      pack[2].length === 5 &&
      typeof pack[2][4] === 'number' &&
      typeof pack[2][2] === 'number'
    ) {
      bom.quote = pack[2][4];
      bom.minimum = pack[2][2];
    }
    return bom;
  } catch {
    return fallback;
  }
}
