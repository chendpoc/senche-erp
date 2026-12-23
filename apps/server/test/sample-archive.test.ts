import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import sharp from 'sharp';
import { buildArchive, type ArchiveRow } from '../src/sample-archive.js';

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
    assert.equal(book.worksheets.length, 9);
    for (const s of book.worksheets) {
      assert.equal(s.rowCount, 2);
      assert.equal(s.getCell('A2').value, 'S01');
      assert.equal(s.views[0].state, 'frozen');
      assert.ok(s.autoFilter);
    }
    assert.equal(book.worksheets[0].getImages().length, 1);
    for (const i of [1, 2]) {
      const drawing = await (
        await JSZip.loadAsync(bytes)
      )
        .file('xl/drawings/drawing' + i + '.xml')
        ?.async('string');
      assert.match(drawing || '', /<xdr:twoCellAnchor/);
    }
    assert.equal(book.worksheets[0].getCell('G2').value, 15.5);
    assert.equal(book.worksheets[1].getCell('P2').value, '=1+1');
    assert.equal(book.worksheets[8].getCell('C2').value, '已下单');
    return book;
  };
  const book = await read(await buildArchive([row], 'xlsx', storage, 'https://example.org'));
  assert.deepEqual(reads, ['photo']);
  assert.equal(
    book.worksheets[3].getCell('D2').hyperlink,
    'https://example.org/api/samples/sample1/dossier-file?key=cloud%3A%2F%2Fone%2Fbom',
  );
  const zip = await JSZip.loadAsync(
    await buildArchive([row], 'zip', storage, 'https://example.org'),
  );
  const offline = await read(await zip.file('样品台账.xlsx')!.async('nodebuffer'));
  for (const [i, ref] of [
    [3, 'cloud://one/bom'],
    [4, 'qa'],
  ] as const) {
    const path = offline.worksheets[i].getCell('D2').hyperlink;
    assert.ok(path.startsWith('附件/S01_测试杯/'));
    assert.equal(await zip.file(path)?.async('string'), ref);
  }
  assert.deepEqual(await zip.file('附件/S01_测试杯/图片.png')?.async('nodebuffer'), png);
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
  for (const s of book.worksheets) {
    assert.equal(s.rowCount, 3);
    assert.equal(s.getCell('A3').value, 'S02');
    assert.match(String(s.autoFilter), /3$/);
  }
  assert.equal(book.worksheets[0].getImages().length, 2);
});
