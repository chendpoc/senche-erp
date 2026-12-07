import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import { invalid } from './rbac-access.mts';

const require = createRequire(import.meta.url);
const maxRows = 500;
function csv(content: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let i = 0; i < content.length; i++) {
    const c = content[i];
    if (quoted) {
      if (c === '"' && content[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') {
        quoted = false;
        closed = true;
      } else field += c;
    } else if (c === ',') {
      row.push(field);
      field = '';
      closed = false;
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && content[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      closed = false;
      if (rows.length > maxRows + 1) invalid();
    } else if (c === '"' && field === '' && !closed) quoted = true;
    else {
      if (closed || c === '"') invalid();
      field += c;
    }
  }
  if (quoted) invalid();
  if (row.length || field || closed) rows.push([...row, field]);
  return rows;
}
function boundWorkbook(data: Buffer) {
  // Check archived AND actual expanded sizes before ExcelJS builds its workbook object graph.
  if (data.length < 22 || data.length > 1024 * 1024) invalid();
  const end = data.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > data.length) invalid();
  const entries = data.readUInt16LE(end + 10);
  if (entries < 1 || entries > 80) invalid();
  let offset = data.readUInt32LE(end + 16);
  let remaining = 8 * 1024 * 1024;
  for (let n = 0; n < entries; n++) {
    if (offset + 46 > end || data.readUInt32LE(offset) !== 0x02014b50) invalid();
    const method = data.readUInt16LE(offset + 10);
    const packed = data.readUInt32LE(offset + 20);
    const size = data.readUInt32LE(offset + 24);
    const local = data.readUInt32LE(offset + 42);
    if (
      size > remaining ||
      size > 4 * 1024 * 1024 ||
      local + 30 > end ||
      data.readUInt32LE(local) !== 0x04034b50
    )
      invalid();
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    if (start + packed > end) invalid();
    if (method === 0) {
      if (packed !== size) invalid();
    } else if (method === 8) {
      if (
        inflateRawSync(data.subarray(start, start + packed), { maxOutputLength: Math.max(1, size) })
          .length !== size
      )
        invalid();
    } else invalid();
    remaining -= size;
    offset +=
      46 + data.readUInt16LE(offset + 28) + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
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
        excel = require('../../../tools/node_modules/exceljs');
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
