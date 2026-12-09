import { createRequire } from 'node:module';
import Papa from 'papaparse';
import { readZipEntries } from './archive.ts';
import { invalid } from './rbac-access.ts';

const require = createRequire(import.meta.url);
const maxRows = 500;
function csv(content: string) {
  const parsed = Papa.parse<string[]>(content, { delimiter: ',', skipEmptyLines: false });
  if (parsed.data.at(-1)?.length === 1 && parsed.data.at(-1)![0] === '') parsed.data.pop();
  if (parsed.errors.length || parsed.data.length > maxRows + 1) invalid();
  return parsed.data;
}
function boundWorkbook(data: Buffer) {
  // Check archived AND actual expanded sizes before ExcelJS builds its workbook object graph.
  if (data.length < 22 || data.length > 1024 * 1024) invalid();
  const files = readZipEntries(data);
  const names = Object.keys(files);
  if (names.length < 1 || names.length > 80) invalid();
  let remaining = 8 * 1024 * 1024;
  for (const name of names) {
    const bytes = files[name];
    if (bytes.length > remaining || bytes.length > 4 * 1024 * 1024) invalid();
    remaining -= bytes.length;
  }
}
export async function importRows(format: 'csv' | 'xlsx', content: string) {
  let rows: unknown[][];
  if (format === 'csv') {
    if (Buffer.byteLength(content) > 256 * 1024) invalid();
    rows = csv(content.replace(/^\uFEFF/, ''));
  } else {
    try {
      if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(content) || content.length > 1400000) invalid();
      const bytes = Buffer.from(content, 'base64');
      boundWorkbook(bytes);
      type Sheet = {
        rowCount: number;
        columnCount: number;
        getRow(index: number): { getCell(column: number): { value: unknown } };
      };
      let excel: {
        Workbook: new () => { worksheets: Sheet[]; xlsx: { load(bytes: Buffer): Promise<unknown> } };
      };
      try {
        excel = require('../export/exceljs.cjs');
      } catch {
        excel = require('exceljs');
      }
      const workbook = new excel.Workbook();
      await workbook.xlsx.load(bytes);
      const sheet = workbook.worksheets[0];
      if (!sheet || sheet.rowCount > maxRows + 1 || sheet.columnCount > 10) invalid();
      rows = [];
      for (let i = 1; i <= sheet.rowCount; i++) {
        const cells = sheet.getRow(i);
        rows.push(Array.from({ length: sheet.columnCount }, (_, j) => cells.getCell(j + 1).value));
      }
    } catch {
      return invalid();
    }
  }
  if (rows.length < 2 || rows.length > maxRows + 1) invalid();
  const headers = rows[0].map((c) => (typeof c === 'string' ? c.trim() : ''));
  const p = headers.findIndex((v) => ['phone', '手机号', '手机号码'].includes(v));
  const n = headers.findIndex((v) => ['name', 'preset_name', '姓名'].includes(v));
  if (p < 0) invalid();
  return rows.slice(1).map((cells, index) => ({
    row: index + 2,
    phone: typeof cells[p] === 'number' && Number.isSafeInteger(cells[p]) ? String(cells[p]) : cells[p],
    name: n < 0 || cells[n] === '' || cells[n] == null ? null : cells[n],
  }));
}
