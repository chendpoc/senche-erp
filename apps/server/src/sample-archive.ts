import { AuthError } from '@senche/database/auth';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import type { NativeStorage } from './native-storage.js';

export type ArchiveRow = {
  id: string;
  code: string;
  productCode: string | null;
  name: string;
  category: string | null;
  owner: string | null;
  family: string;
  stock: number;
  received: number;
  shelf: string | null;
  missing: number;
  decisions: Record<string, string> | null;
  values: Record<string, string | number | null>;
  files: Record<string, { name: string; mime: string }>;
};

type Column = [string, string, number];
const identity: Column[] = [
  ['code', '样品编码', 19],
  ['name', '产品名称', 24],
];
const photo: Column = ['thumbnail', '产品图片', 16];
const price: Column = ['buyer_quoted_price', '参考报价（元）', 17];
const overview: Column[] = [
  ['productCode', '产品编码', 18],
  ['category', '品类', 16],
  ['owner', '负责人', 16],
];
const stock: Column[] = [
  ['received', '实收数量', 13],
  ['stock', '在库数量', 13],
  ['shelf', '货位', 22],
];
const qa: Column = ['qa', '资质审核', 14],
  bid: Column = ['bid', '报价审核', 14];
const tabs: [string, Column[]][] = [
  [
    '01 样品总览',
    [
      photo,
      ...overview,
      price,
      ...stock,
      qa,
      bid,
      ['decision', '产品会结论', 16],
      ['note', '评审意见', 32],
      ['completion', '资料状态', 16],
    ],
  ],
  [
    '02 样品基础信息',
    [
      photo,
      ...overview,
      ['product_parameters', '产品参数', 35],
      ['tracking_number', '快递单号', 22],
      ['storage_requirements', '存储要求', 24],
      ['content_weight_kg', '内容物重量（kg）', 20],
      ['shelf_life_days', '保质期（天）', 16],
      ['expires', '到期日期', 16],
      ...stock,
      ['memo', '补充说明', 36],
      ['picture', '产品原图', 25],
    ],
  ],
  [
    '03 工厂信息',
    [
      ['supplier', '工厂名称', 28],
      ['endorsement', '工厂背书', 32],
      ['license', '营业执照或工厂实拍', 30],
      ['organization_code', '组织机构代码', 22],
      ['capacity', '产能', 20],
      ['contact', '工厂负责人', 16],
      ['factory_address', '工厂地址', 36],
      ['factory_track', '快递单号', 22],
      ['packaging_days', '包材时间（天）', 18],
      ['production_days', '大货时间（天）', 18],
      ['supplier_risk_free', '供应商风险', 16],
      ['risk_reason', '风险说明', 28],
      ['credentials_complete', '供应商资质', 16],
      qa,
      ['factory_note', '补充说明', 32],
    ],
  ],
  [
    '04 核价与 BOM',
    [
      ['family', 'BOM 类型', 18],
      ['bom', 'BOM 原文件', 32],
      price,
      bid,
      ['price_note', '补充说明', 32],
    ],
  ],
  [
    '05 品控',
    [
      ['quality_result', '是否合格', 16],
      ['quality_report', '品控报告', 32],
      ['quality_notes', '补充说明', 40],
    ],
  ],
  [
    '06 验厂',
    [
      ['qc_passed', '是否合格', 16],
      ['inspection_report', '验厂报告', 32],
      ['qc_failure_reason', '补充说明', 40],
    ],
  ],
  [
    '07 设计',
    [
      ['design_drawings', '设计图', 32],
      ['design_notes', '补充说明', 40],
    ],
  ],
  [
    '08 仓配',
    [
      ['logistics_supplement', '仓配附件', 32],
      ['logistics_notes', '补充说明', 40],
    ],
  ],
  [
    '09 下单',
    [
      ['order_decision', '是否下单', 16],
      ['ceo_notes', '补充说明', 40],
    ],
  ],
];
const attachmentKeys = [
  'picture',
  'license',
  'buyer_bom_file',
  'other_bom_file',
  'quality_report',
  'inspection_report',
  'design_drawings',
  'logistics_supplement',
];
const numeric = new Set([
  'buyer_quoted_price',
  'packaging_days',
  'production_days',
  'content_weight_kg',
  'shelf_life_days',
]);
const colors: Record<string, string> = {
  通过: '047857',
  定品: '047857',
  合格: '047857',
  已下单: '047857',
  不合格: 'B42318',
  不通过: 'B42318',
  淘汰: 'B42318',
  待审核: '995900',
  留样: '995900',
  有风险: 'B42318',
  待补充: '995900',
};
function safeName(raw: string) {
  const clean = Array.from(raw.normalize('NFC'), (c) => (c.charCodeAt(0) < 32 ? '_' : c))
    .join('')
    .replace(/[\\/:*?"<>|#%]/g, '_')
    .trim()
    .replace(/[. ]+$/g, '');
  return (
    (!clean || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(clean) ? '_' : '') + clean
  );
}
function unique(raw: string, used: Set<string>) {
  const name = safeName(raw);
  const pos = name.lastIndexOf('.');
  const base = pos > 0 ? name.slice(0, pos) : name,
    ext = pos > 0 ? name.slice(pos) : '';
  let value = name;
  for (let i = 2; used.has(value.toLowerCase()); i++) value = base + ' (' + i + ')' + ext;
  used.add(value.toLowerCase());
  return value;
}
function sheet(book: ExcelJS.Workbook, title: string, columns: Column[], index: number) {
  const color = index === 0 ? '164563' : '146B68';
  const tab = book.addWorksheet(title, {
    properties: { tabColor: { argb: 'FF' + color } },
    views: [{ state: 'frozen', xSplit: 2, ySplit: 1, showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  tab.columns = [...identity, ...columns].map(([key, header, width]) => ({ key, header, width }));
  const head = tab.getRow(1);
  head.height = 30;
  head.eachCell((c) => {
    c.font = { name: 'Microsoft YaHei', size: 10, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + color } };
    c.alignment = { horizontal: 'center', vertical: 'middle' };
  });
  return tab;
}
export async function buildArchive(
  rows: ArchiveRow[],
  format: 'zip' | 'xlsx',
  storage: Pick<NativeStorage, 'read'>,
  origin: string,
) {
  const book = new ExcelJS.Workbook();
  const sheets = tabs.map(([name, cols], i) => sheet(book, name, cols, i));
  const zip = format === 'zip' ? new JSZip() : undefined;
  const folders = new Set<string>();
  let size = 0;
  for (const [index, s] of rows.entries()) {
    const values: Record<string, ExcelJS.CellValue> = {
      ...s.values,
      code: s.code,
      name: s.name,
      productCode: s.productCode,
      category: s.category,
      owner: s.owner,
      stock: s.stock,
      received: s.received,
      shelf: s.shelf,
      family: s.family === 'food' ? '食品 BOM' : '非食品 BOM',
      completion: s.missing ? '待补充' : '已完善',
      qa: s.decisions ? s.decisions.qa || '待审核' : null,
      bid: s.decisions ? s.decisions.bid || '待审核' : null,
      decision: s.decisions ? s.decisions.decision || '未评审' : null,
      note: s.decisions?.note,
    };
    const folder = '附件/' + unique(s.code + '_' + s.name.slice(0, 40), folders) + '/';
    const used = new Set<string>();
    let image: number | undefined;
    for (const key of attachmentKeys) {
      const ref = s.values[key];
      if (!ref) continue;
      const meta = s.files[key];
      if (typeof ref !== 'string' || !meta || !storage.read)
        throw new AuthError('INVALID_ARGUMENT', s.code + ' 的附件不可用，请检查后重试', 400);
      const file = unique(meta.name, used);
      const url = new URL('/api/samples/' + encodeURIComponent(s.id) + '/dossier-file', origin);
      url.searchParams.set('key', ref);
      values[key] = { text: meta.name, hyperlink: zip ? folder + file : url.href };
      if (!zip && key !== 'picture') continue;
      const data = await storage.read(ref);
      if (zip) {
        size += data.length;
        if (size > 128 * 1024 * 1024)
          throw new AuthError('INVALID_ARGUMENT', '附件超过 128 MB，请分批导出', 400);
        zip.file(folder + file, data);
      }
      if (key === 'picture') {
        const thumb = await sharp(data)
          .rotate()
          .resize(200, 144, { fit: 'contain', background: '#ffffff' })
          .extend({ top: 12, bottom: 12, left: 12, right: 12, background: '#ffffff' })
          .jpeg({ quality: 85 })
          .toBuffer();
        image = book.addImage({ base64: thumb.toString('base64'), extension: 'jpeg' });
      }
    }
    values.bom = s.family === 'food' ? values.buyer_bom_file : values.other_bom_file;
    for (const [i, tab] of sheets.entries()) {
      // ExcelJS may allocate the next row as the bottom edge of an image.
      const row = tab.getRow(index + 2);
      let lines = 1;
      tab.columns.forEach((col, j) => {
        const key = col.key!;
        const cell = row.getCell(j + 1);
        const v = values[key];
        const link = !!v && typeof v === 'object' && 'hyperlink' in v;
        cell.value =
          numeric.has(key) && v != null && v !== '' && Number.isFinite(Number(v))
            ? Number(v)
            : (v ?? null);
        if (key === 'buyer_quoted_price') cell.numFmt = '#,##0.00##';
        const text = link ? v.text : String(v ?? '');
        lines = Math.max(
          lines,
          text
            .split('\n')
            .reduce((n, t) => n + Math.max(1, Math.ceil((t.length * 2) / (col.width! - 2))), 0),
        );
        const status = Object.hasOwn(colors, text) ? colors[text] : undefined;
        cell.font = {
          name: 'Microsoft YaHei',
          size: 10,
          bold: key === 'name' || !!status,
          underline: link,
          color: { argb: 'FF' + (link ? '1261A6' : status || '263D50') },
        };
        cell.alignment = {
          vertical: 'middle',
          horizontal: typeof cell.value === 'number' ? 'right' : 'left',
          wrapText: true,
          indent: 1,
        };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: row.number % 2 ? 'FFF0F6F9' : 'FFFFFFFF' },
        };
        cell.border = { bottom: { style: 'thin', color: { argb: 'FFDCE7EE' } } };
      });
      row.height = Math.min(405, Math.max(i < 2 && image !== undefined ? 63 : 30, lines * 16 + 8));
      // Use a cell range so ExcelJS writes a standards-compliant two-cell anchor.
      if (i < 2 && image !== undefined) tab.addImage(image, `C${row.number}:C${row.number}`);
    }
  }
  for (const tab of sheets)
    tab.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: rows.length + 1, column: tab.columnCount },
    };
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  if (!zip) return bytes;
  zip.file('样品台账.xlsx', bytes);
  return zip.generateAsync({ type: 'nodebuffer' });
}
