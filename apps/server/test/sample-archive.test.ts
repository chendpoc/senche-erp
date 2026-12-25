import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import { archiveName, buildArchive, type ArchiveRow } from '../src/sample-archive.js';

const row: ArchiveRow = {
  id: 'sample1',
  code: 'S01',
  productCode: 'P01',
  name: '测试杯',
  category: '杯壶',
  owner: '李明',
  family: 'other',
  received: 3,
  stock: 2,
  shelf: 'A2',
  missing: 1,
  decisions: { qa: '通过', decision: '留样' },
  values: {
    picture: 'photo',
    other_bom_file: 'cloud://one/bom',
    quality_report: 'qa',
    buyer_quoted_price: '15.50',
    memo: '=1+1',
    order_decision: '已下单',
  },
  files: {
    picture: { name: '图片.png', mime: 'image/png' },
    other_bom_file: {
      name: '原件.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
    quality_report: {
      name: '原件.xlsx',
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    },
  },
};

test('online ledger embeds photos and uses authorized links, ZIP keeps distinct unmodified originals', async () => {
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#ddaabb' } })
    .png()
    .toBuffer();
  const reads: string[] = [];
  const storage = {
    async read(key: string) {
      reads.push(key);
      return key === 'photo' ? png : Buffer.from(key);
    },
  };
  const read = async (bytes: Buffer) => {
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(Uint8Array.from(bytes).buffer);
    assert.deepEqual(
      book.worksheets.map((s) => s.name),
      ['样品档案', '工厂资料', 'BOM 报价', '业务资料'],
    );
    const [home, , quote, business] = book.worksheets;
    assert.equal(home.getImages().length, 1);
    assert.equal(home.getCell('C7').value, 15.5);
    assert.equal(home.getCell('D19').value, '=1+1');
    assert.equal(business.getCell('B9').value, '已下单');
    assert.match(quote.getCell('A7').text, /打开 BOM 原件/);
    return book;
  };
  const book = await read(await buildArchive([row], 'xlsx', storage, 'https://example.org'));
  assert.deepEqual(reads, ['photo', 'cloud://one/bom']);
  assert.equal(
    book.worksheets[2].getCell('B4').hyperlink,
    'https://example.org/api/samples/sample1/dossier-file?key=cloud%3A%2F%2Fone%2Fbom',
  );
  const zip = await JSZip.loadAsync(
    await buildArchive([row], 'zip', storage, 'https://example.org'),
  );
  const folder = '01_测试杯_S01/';
  const offline = await read(await zip.file(folder + '测试杯_S01.xlsx')!.async('nodebuffer'));
  for (const [i, cell, name, ref] of [
    [2, 'B4', '原件.xlsx', 'cloud://one/bom'],
    [3, 'C5', '原件 (2).xlsx', 'qa'],
  ] as const) {
    assert.equal(offline.worksheets[i].getCell(cell).hyperlink, name);
    assert.equal(await zip.file(folder + name)?.async('string'), ref);
  }
  assert.deepEqual(await zip.file(folder + '图片.png')?.async('nodebuffer'), png);
});
test('business filenames use product, code or count and Beijing date', () => {
  assert.equal(archiveName([{ ...row, name: '玻璃/杯' }], 'xlsx'), '玻璃_杯_S01.xlsx');
  assert.equal(
    archiveName([row, row], 'zip', new Date('2026-12-23T16:01:00Z')),
    '样品档案_2件_2026-12-24.zip',
  );
});
test('BOM uses cached amounts and keeps unrecognized tables without executing formulas', async () => {
  const source = new ExcelJS.Workbook();
  source
    .addWorksheet('物料报价')
    .addRows([
      ['明细'],
      ['物料名称', '单位', '用量', '单价（元）', '金额（元）'],
      ['茶叶', '克', 116, 0.048, { formula: 'C3*D3', result: 5.568 }],
    ]);
  source
    .addWorksheet('包装交付')
    .addRows([
      ['交付'],
      ['规格', '装箱数', '起订量', '交期（天）', '含税报价（元）'],
      ['罐', 24, 1200, 12, 9.8],
    ]);
  source.addWorksheet('其他').addRows([['说明', { formula: '2+2', result: 4 }]]);
  const storage = {
    async read() {
      return Buffer.from(await source.xlsx.writeBuffer());
    },
  };
  const tea = {
    ...row,
    family: 'food' as const,
    values: { buyer_bom_file: 'tea' },
    files: { buyer_bom_file: row.files.other_bom_file },
  };
  const out = new ExcelJS.Workbook();
  await out.xlsx.load(
    Uint8Array.from(await buildArchive([tea], 'xlsx', storage, 'https://example.org')).buffer,
  );
  const sheet = out.worksheets[2];
  assert.equal(sheet.getCell('G9').value, 9.8);
  assert.equal(sheet.getCell('B12').value, '原料或包材');
  assert.equal(sheet.getCell('F14').result, 5.568);
  assert.equal(sheet.getCell('B17').value, 4);
  assert.equal(sheet.getCell('F21').result, 11760);
});
test('missing authorized file metadata does not expose a reference or produce a partial archive', async () => {
  await assert.rejects(
    buildArchive([{ ...row, files: {} }], 'zip', {}, 'https://example.org'),
    /附件不可用/,
  );
});

test('images never insert blank rows between samples or extend the filter range', async () => {
  const png = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#ddaabb' } })
    .png()
    .toBuffer();
  const storage = {
    async read() {
      return png;
    },
  };
  const bytes = await buildArchive(
    [row, { ...row, code: 'S02' }],
    'xlsx',
    storage,
    'https://example.org',
  );
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  assert.deepEqual(
    book.worksheets.map((s) => s.name),
    ['样品总览', '样品明细', '工厂明细', '报价汇总', '业务明细'],
  );
  for (const [i, s] of book.worksheets.entries()) {
    assert.equal(s.rowCount, 6);
    assert.equal(s.getCell(i === 0 ? 'C6' : 'A6').value, 'S02');
    assert.match(String(s.autoFilter), /6$/);
    assert.equal(s.views[0].state, 'frozen');
  }
  assert.equal(book.worksheets[0].getCell('B5').text, '测试杯');
  assert.equal(book.worksheets[0].getImages().length, 2);
});
