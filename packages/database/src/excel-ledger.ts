import { createRequire } from 'node:module';
import type * as ExcelJS from 'exceljs' with { 'resolution-mode': 'require' };

const require = createRequire(import.meta.url);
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

export async function buildLedgerWorkbook(rows: Record<string, unknown>[]) {
  const excel = require('exceljs') as typeof ExcelJS;
  const book = new excel.Workbook();
  const sheet = book.addWorksheet('样品台账', { views: [{ state: 'frozen', ySplit: 1 }] });
  sheet.addRow(fields.map(([, label]) => label)).font = { bold: true };
  for (const row of rows)
    sheet.addRow(fields.map(([key]) => {
      const value = key === 'status' ? row.selectionLabel ?? row.status : row[key];
      return value !== null && typeof value === 'object'
        ? JSON.stringify(value)
        : value as string | number | boolean | null | undefined;
    }));
  fields.forEach((_, index) => {
    sheet.getColumn(index + 1).width = index < 3 ? 24 : 18;
  });
  return Buffer.from(await book.xlsx.writeBuffer());
}
