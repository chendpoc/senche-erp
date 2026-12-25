import { AuthError } from '@senche/database/auth';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { readBom, type Bom } from './archive-bom.js';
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
const base: Column[] = [
  ['product_parameters', '产品参数', 35],
  ['tracking_number', '快递单号', 22],
  ['storage_requirements', '存储要求', 24],
  ['content_weight_kg', '内容物重量（kg）', 20],
  ['shelf_life_days', '保质期（天）', 16],
  ['expires', '到期日期', 16],
  ...stock,
  ['memo', '补充说明', 36],
];
const factoryCols: Column[] = [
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
  ['factory_note', '补充说明', 32],
];
const tabs: [string, Column[]][] = [
  [
    '样品总览',
    [
      photo,
      identity[1],
      identity[0],
      price,
      overview[2],
      qa,
      bid,
      ['decision', '产品会结论', 16],
      ['note', '评审意见', 30],
    ],
  ],
  [
    '样品明细',
    [
      ...identity,
      ...overview,
      ...base,
      ['picture', '产品原图', 25],
      ['completion', '资料状态', 16],
    ],
  ],
  ['工厂明细', [...identity, ...factoryCols]],
  [
    '报价汇总',
    [
      ...identity,
      ['family', '报价类型', 18],
      price,
      ['quote', '含税报价', 17],
      ['total', '物料合计', 17],
      ['gap', '差额', 16],
      bid,
      ['detail', '报价明细', 24],
      ['bom', 'BOM 原件', 30],
      ['price_note', '报价说明', 30],
    ],
  ],
  [
    '业务明细',
    [
      ...identity,
      ['quality_result', '品控', 14],
      ['quality_report', '品控报告', 24],
      ['quality_notes', '品控说明', 30],
      ['qc_passed', '验厂', 14],
      ['inspection_report', '验厂报告', 24],
      ['qc_failure_reason', '验厂说明', 30],
      ['design_drawings', '设计图', 24],
      ['design_notes', '设计说明', 30],
      ['logistics_supplement', '仓配附件', 24],
      ['logistics_notes', '仓配说明', 30],
      ['order_decision', '下单', 15],
      ['ceo_notes', '下单说明', 30],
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
type Values = Record<string, ExcelJS.CellValue>;
const dark = '233B50',
  light = 'E9F2F7',
  white = 'FFFFFF';
const yuan = '"¥"#,##0.00##';
function stem(s: ArchiveRow) {
  return safeName([...s.name].slice(0, 40).join('') + '_' + [...s.code].slice(0, 30).join(''));
}
export function archiveName(rows: ArchiveRow[], format: 'xlsx' | 'zip', now = new Date()) {
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
  return (
    (rows.length === 1
      ? stem(rows[0])
      : (format === 'zip' ? '样品档案' : '样品台账') + '_' + rows.length + '件_' + date) +
    '.' +
    format
  );
}
function cell(
  tab: ExcelJS.Worksheet,
  n: number,
  j: number,
  v: ExcelJS.CellValue,
  fill = white,
  bold = false,
  end = j,
  size = 11,
) {
  if (end > j) tab.mergeCells(n, j, n, end);
  const row = tab.getRow(n),
    c = row.getCell(j);
  c.value = v ?? null;
  const link = v && typeof v === 'object' && 'hyperlink' in v;
  const text = link ? v.text : typeof v === 'string' ? v : '';
  const color = Object.hasOwn(colors, text) ? colors[text] : undefined;
  c.font = {
    name: 'Microsoft YaHei',
    size,
    bold: bold || !!color,
    underline: !!link,
    color: { argb: 'FF' + (fill === dark ? white : link ? '1261A6' : color || dark) },
  };
  c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + fill } };
  c.alignment = {
    vertical: 'middle',
    horizontal: end > j && bold ? 'left' : 'center',
    wrapText: true,
  };
  if (v instanceof Date) c.numFmt = 'yyyy-mm-dd';
  let width = 0;
  for (let k = j; k <= end; k++) width += tab.getColumn(k).width || 16;
  const lines = text
    .split('\n')
    .reduce(
      (sum, t) =>
        sum + Math.max(1, Math.ceil(t.replace(/[^\x00-\x7f]/g, 'xx').length / (width - 3))),
      0,
    );
  row.height = Math.max(row.height || 0, Math.min(405, lines * 18 + 9));
  return c;
}
function page(book: ExcelJS.Workbook, name: string, title: string, widths: number[], list = false) {
  const t = book.addWorksheet(name, {
    views: [
      list
        ? { state: 'frozen', xSplit: 2, ySplit: 4, showGridLines: false }
        : { showGridLines: false },
    ],
    pageSetup: {
      paperSize: 9,
      orientation: list ? 'landscape' : 'portrait',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: list ? 0 : 1,
      printTitlesRow: list ? '1:4' : undefined,
    },
  });
  t.columns = widths.map((width) => ({ width }));
  cell(t, 1, 1, title, white, true, widths.length, 16);
  t.getRow(1).height = 36;
  cell(t, 2, 1, name, light, true, widths.length);
  t.getRow(3).height = 8;
  return t;
}
function line(t: ExcelJS.Worksheet, n: number, a: ExcelJS.CellValue[], head = false) {
  a.forEach((x, j) => cell(t, n, j + 1, x, head ? dark : n % 2 ? 'F4F8FA' : white, head));
}
function jump(text: string, sheet: string, n = 1) {
  return { text, hyperlink: "#'" + sheet + "'!A" + n };
}
function photoAt(t: ExcelJS.Worksheet, img: Buffer | undefined, range: string) {
  if (img)
    t.addImage(t.workbook.addImage({ base64: img.toString('base64'), extension: 'jpeg' }), range);
}
function bomRows(t: ExcelJS.Worksheet, n: number, b: Bom, food: boolean, v: Values) {
  const band = (title: string) => cell(t, n++, 1, title, light, true, 7);
  if (b.notice) band(b.notice);
  let totalRow = 0;
  if (b.quote != null) {
    const delivery = b.tables.find((t) => t.title === '包装交付')!.rows[2];
    band('报价与交付');
    line(t, n++, ['样品编码', '工厂', '规格', '装箱数', '起订量', '交期（天）', '含税报价'], true);
    line(t, n++, [v.code, v.supplier, ...delivery]);
    t.getCell('G' + (n - 1)).numFmt = yuan;
    n++;
  }
  for (const table of b.tables) {
    if (table.title === '包装交付' && b.quote != null) continue;
    band(table.title === '物料报价' && b.total != null ? '单件物料明细' : table.title);
    if (table.title === '物料报价' && b.total != null) {
      line(
        t,
        n++,
        [
          '序号',
          food ? '原料或包材' : '零部件',
          '单位',
          '单耗',
          '单价（元）',
          '金额（元）',
          '金额占比',
        ],
        true,
      );
      const start = n;
      const parts = table.rows.slice(2);
      for (const [i, a] of parts.entries()) {
        line(t, n, [i + 1, ...a.slice(0, 5)]);
        t.getCell('E' + n).numFmt = t.getCell('F' + n).numFmt = '0.000###';
        if (b.total !== 0)
          cell(t, n, 7, {
            formula: 'IFERROR(F' + n + '/F' + (start + parts.length) + ',"")',
            result: Number(a[4]) / b.total,
          }).numFmt = '0.0%';
        n++;
      }
      totalRow = n;
      cell(t, n, 1, '已列物料合计', light, true, 5);
      cell(
        t,
        n,
        6,
        { formula: 'SUM(F' + start + ':F' + (n - 1) + ')', result: b.total },
        light,
        true,
      ).numFmt = yuan;
      n++;
    } else {
      for (const [i, a] of table.rows.entries()) {
        if (i === 0 && a.filter((x) => x != null).length === 1) {
          cell(
            t,
            n++,
            1,
            a.find((x) => x != null),
            white,
            true,
            7,
          );
          continue;
        }
        for (let j = t.columnCount + 1; j <= a.length; j++) t.getColumn(j).width = 18;
        line(t, n++, a, i === 1 && table.title === '包装交付');
      }
    }
    n++;
  }
  if (b.quote != null && b.minimum != null) {
    band('单件报价核对');
    line(t, n++, ['项目', '含税报价', '物料合计', '差额', '批量数量', '含税总额', '单位'], true);
    line(t, n, [
      '按起订量',
      b.quote,
      b.total == null ? null : { formula: 'F' + totalRow, result: b.total },
      b.total == null ? null : { formula: 'B' + n + '-C' + n, result: b.quote - b.total },
      b.minimum,
      { formula: 'B' + n + '*E' + n, result: b.minimum * b.quote },
      '元',
    ]);
    for (const col of ['B', 'C', 'D', 'F']) t.getCell(col + n).numFmt = yuan;
    if (b.total != null)
      cell(t, n + 1, 1, '差额为含税报价减去已列物料金额，未扣除其他费用。', white, false, 7);
    n += 2;
  }
  return n;
}
function card(v: Values, img: Buffer | undefined, b: Bom) {
  const book = new ExcelJS.Workbook();
  const pageFor = (name: string) => page(book, name, v.name + '    ' + v.code, [20, 26, 20, 31]);
  const home = pageFor('样品档案'),
    factory = pageFor('工厂资料'),
    quote = page(book, 'BOM 报价', v.name + '    ' + v.family, [18, 24, 16, 14, 21, 18, 15]),
    business = pageFor('业务资料');
  const pair = (t: ExcelJS.Worksheet, n: number, items: ExcelJS.CellValue[]) =>
    items.forEach((a, j) => cell(t, n, j + 1, a ?? '—', j % 2 ? white : light, j % 2 === 0));
  photoAt(home, img, 'A4:A8');
  [
    ['产品编码', v.productCode],
    ['品类', v.category],
    ['负责人', v.owner],
    ['参考报价', v.buyer_quoted_price],
    ['货位', v.shelf],
  ].forEach(([k, x], i) => {
    cell(home, 4 + i, 2, k, light, true);
    const c = cell(home, 4 + i, 3, x, white, true, 4, i === 3 ? 16 : 11);
    if (i === 3) c.numFmt = yuan;
  });
  pair(home, 9, ['产品原图', v.picture, '资料状态', v.completion]);
  line(home, 11, ['供应商风险', '资质审核', '报价审核', '产品会结论'], true);
  line(home, 12, [v.supplier_risk_free, v.qa, v.bid, v.decision]);
  cell(home, 13, 1, '评审意见', light, true);
  cell(home, 13, 2, v.note, white, false, 4);
  const fields = (t: ExcelJS.Worksheet, start: number, cols: Column[]) => {
    for (let i = 0; i < cols.length; i += 2)
      pair(
        t,
        start + i / 2,
        cols.slice(i, i + 2).flatMap(([k, l]) => [l, v[k]]),
      );
  };
  fields(home, 15, base);
  line(home, 23, [
    jump('工厂资料', factory.name),
    jump('BOM 报价', quote.name),
    jump('业务资料', business.name),
  ]);
  fields(factory, 4, factoryCols);
  pair(factory, 12, ['资质审核', v.qa]);
  pair(quote, 4, ['原始文件', v.bom, '报价审核', v.bid, '参考报价', v.buyer_quoted_price]);
  quote.getCell('F4').numFmt = yuan;
  cell(quote, 5, 1, '报价说明', light, true);
  cell(quote, 5, 2, v.price_note, white, false, 7);
  const last = bomRows(quote, 7, b, v.family === '食品 BOM', v);
  line(business, 4, ['项目', '结果', '附件', '补充说明'], true);
  [
    ['品控', v.quality_result, v.quality_report, v.quality_notes],
    ['验厂', v.qc_passed, v.inspection_report, v.qc_failure_reason],
    ['设计', null, v.design_drawings, v.design_notes],
    ['仓配', null, v.logistics_supplement, v.logistics_notes],
    ['下单', v.order_decision, null, v.ceo_notes],
  ].forEach((a, i) => line(business, 5 + i, a));
  for (const [t, n] of [
    [factory, 14],
    [business, 11],
    [quote, last + 1],
  ] as const)
    cell(t, n, 1, jump('返回样品档案', home.name));
  return book;
}
export async function buildArchive(
  rows: ArchiveRow[],
  format: 'zip' | 'xlsx',
  storage: Pick<NativeStorage, 'read'>,
  origin: string,
) {
  const book = new ExcelJS.Workbook();
  const sheets =
    rows.length === 1
      ? []
      : tabs.map(([title, cols]) => {
          const t = page(
            book,
            title,
            '样品台账    ' + rows.length + ' 件',
            cols.map((c) => c[2]),
            true,
          );
          line(
            t,
            4,
            cols.map((c) => c[1]),
            true,
          );
          t.autoFilter = {
            from: { row: 4, column: 1 },
            to: { row: 4 + rows.length, column: cols.length },
          };
          return t;
        });
  let next = rows.length + 7;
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

    for (const key of numeric) {
      const value = values[key];
      if (value != null && value !== '' && Number.isFinite(Number(value)))
        values[key] = Number(value);
    }
    if (typeof values.expires === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(values.expires))
      values.expires = new Date(values.expires + 'T00:00:00Z');
    const folder = unique(String(index + 1).padStart(2, '0') + '_' + stem(s), folders) + '/';
    const cardName = stem(s) + '.xlsx';
    const used = new Set([cardName.toLowerCase()]);
    const local: Values = {};
    let image: Buffer | undefined;
    let bom: Bom = { tables: [], notice: '未提供可查看的 BOM 报价表' };
    const bomKey = s.family === 'food' ? 'buyer_bom_file' : 'other_bom_file';
    for (const key of attachmentKeys) {
      if (key.endsWith('bom_file') && key !== bomKey) continue;
      const ref = s.values[key];
      if (!ref) continue;
      const meta = s.files[key];
      if (typeof ref !== 'string' || !meta || !storage.read)
        throw new AuthError('INVALID_ARGUMENT', s.code + ' 的附件不可用，请检查后重试', 400);
      const file = unique(meta.name, used);
      local[key] = { text: meta.name, hyperlink: file };
      const url = new URL('/api/samples/' + encodeURIComponent(s.id) + '/dossier-file', origin);
      url.searchParams.set('key', ref);
      values[key] = { text: meta.name, hyperlink: zip ? folder + file : url.href };

      if (!zip && key !== 'picture' && key !== bomKey) continue;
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
        image = thumb;
      }
      if (key === bomKey) bom = await readBom(data);
    }
    values.bom = values[bomKey];
    if (zip || rows.length === 1) {
      const single = card(zip ? { ...values, ...local, bom: local[bomKey] } : values, image, bom);
      const bytes = Buffer.from(await single.xlsx.writeBuffer());
      if (!zip) return bytes;
      zip.file(folder + cardName, bytes);
    }
    if (!sheets.length) continue;
    values.total = bom.total;
    values.quote = bom.quote;
    if (bom.total != null && bom.quote != null)
      values.gap = {
        formula: 'E' + (index + 5) + '-F' + (index + 5),
        result: bom.quote - bom.total,
      };
    if (bom.tables.length) {
      values.detail = jump('查看明细', '报价汇总', next);
      cell(sheets[3], next++, 1, s.name + '    ' + s.code, dark, true, 7);
      next = bomRows(sheets[3], next, bom, s.family === 'food', values) + 1;
    } else values.detail = bom.notice;
    for (const [i, t] of sheets.entries()) {
      const n = index + 5;
      const cells = tabs[i][1].map(([k]) => values[k]);
      if (i === 0)
        cells[1] = zip
          ? { text: s.name, hyperlink: folder + cardName }
          : jump(s.name, '样品明细', n);
      line(t, n, cells);
      tabs[i][1].forEach(([key], j) => {
        if (['buyer_quoted_price', 'total', 'quote', 'gap'].includes(key))
          t.getRow(n).getCell(j + 1).numFmt = yuan;
      });
      if (i === 0 && image) {
        t.getRow(n).height = Math.max(70, t.getRow(n).height!);
        photoAt(t, image, 'A' + n + ':A' + n);
      }
    }
  }
  if (sheets.length) {
    const bytes = Buffer.from(await book.xlsx.writeBuffer());
    if (!zip) return bytes;
    zip.file('00_样品汇总台账.xlsx', bytes);
  }
  return zip!.generateAsync({ type: 'nodebuffer' });
}
