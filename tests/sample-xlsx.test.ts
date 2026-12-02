const test = require('node:test');
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const tool = createRequire(resolve('tools/package.json'));
const excel = tool('exceljs/dist/exceljs.min.js');
const engine = tool('re2js').RE2JS;
const service = require('../cloudfunctions/sencheWarehouse/export/index.ts');

const quantities = {
  declaredQty: 5,
  actualArrivalQty: 4,
  closedShortageQty: null,
  unfilledQty: null,
  excessPendingQty: 0,
  availableQty: 2,
};
const all = { scope: 'all' };
const request = 'export-test-00000001';
function fixture(count = 13) {
  const admin = { id: 'alice', name: '仓管', role: 'admin', active: true, sampleExport: true };
  const samples = Array.from({ length: count }, (_, i) => ({
    id: 'sample-' + i,
    code: String(i + 1).padStart(16, '0'),
    name: i === 0 ? '=HYPERLINK("synthetic")' : i === 1 ? '壶+\né' : '杯' + i,
    ownerId: i % 2 ? 'bob' : 'alice',
    ownerName: '仓管',
    supplier: '厂家A',
    brand: 'BRAND',
    status: i % 2 ? 'pending' : 'stored',
    statusLabel: i % 2 ? '待寄出' : '核收结算',
    createdAt: i === 1 ? '2026-11-24T16:00:00Z' : '2026-11-25 00:00:00',
    category: ['家居', '用品', i % 2 ? '壶' : '杯'],
    units: [
      { shelfId: 's2', shelfName: '北架', status: 'stored' },
      { shelfId: 's1', shelfName: '东架', status: 'stored' },
      { shelfId: 's1', shelfName: '东架', status: 'stored' },
      { shelfId: 'old', shelfName: '旧架', status: 'scrapped' },
    ],
    arrivalSummary: { ...quantities, ...(i === 1 ? { closedShortageQty: 1, unfilledQty: 0 } : {}) },
    cost: 999999,
    trackingNo: 'PRIVATE-TRACKING',
  }));
  const snapshot = {
    user: admin,
    users: [admin, { id: 'bob', name: '仓管', role: 'buyer', active: true }],
    categories: [],
    categoryNodes: [
      { id: 'parent', path: ['家居'] },
      { id: 'child', path: ['家居', '用品'] },
      { id: 'leaf', path: ['家居', '用品', '杯'] },
    ],
    shelves: [
      { id: 's1', name: '东架' },
      { id: 's2', name: '北架' },
      { id: 'old', name: '旧架' },
    ],
    samples,
  };
  const records = new Map();
  const options = {
    snapshot,
    scope: { id: 'wh', memberId: admin.id, accountId: 'account-1' },
    secret: 'offline-test',
    revision: 7,
    current: async () => true,
    excel,
    engine,
    clock: () => Date.UTC(2026, 10, 25, 1),
    journal: {
      read: async (key) => records.get(key) || null,
      insert: async (key, row) => {
        if (!records.has(key)) records.set(key, row);
        return records.get(key);
      },
    },
  };
  function preview(query = all, overrides = {}) {
    return service.run({ ...options, ...overrides, action: 'previewSampleExport', args: [query] });
  }
  function download(query, token, id = request, overrides = {}) {
    return service.run({ ...options, ...overrides, action: 'exportSamplesXlsx', args: [query, token, id] });
  }
  return { snapshot, records, options, preview, download };
}
const filtered = (opts) => ({ scope: 'filtered', ...opts });

test('export requires an explicit live administrative grant for the confirmed account and warehouse', async () => {
  for (const loss of [
    { active: false },
    { role: 'buyer' },
    { sampleExport: false },
    { sampleExport: undefined },
    { id: 'other' },
  ]) {
    const f = fixture();
    const token = (await f.preview()).previewToken;
    Object.assign(f.snapshot.user, loss);
    await assert.rejects(f.preview(), { code: 'EXPORT_ACCESS' });
    await assert.rejects(f.download(all, token), { code: 'EXPORT_ACCESS' });
    assert.equal(f.records.size, 0);
  }
  const f = fixture();
  const token = (await f.preview()).previewToken;
  for (const scope of [
    { ...f.options.scope, id: 'other' },
    { ...f.options.scope, accountId: 'other' },
  ]) {
    await assert.rejects(f.download(all, token, request, { scope }), { code: 'EXPORT_STALE' });
  }
});

test('query matches descendant paths, per-field OR, cross-field AND, safe patterns and Beijing dates', async () => {
  const f = fixture();
  f.snapshot.samples.push({ ...f.snapshot.samples[0], id: 'deleted', deleted: true }, f.snapshot.samples[0]);
  const query = filtered({
    categoryId: 'child',
    statuses: ['stored', 'pending'],
    ownerIds: ['alice', 'bob'],
    shelfIds: ['s1', 's2'],
    from: '2026-11-25',
    until: '2026-11-25',
  });
  assert.equal((await f.preview(query)).total, 13);
  assert.equal((await f.preview({ ...query, ownerIds: ['alice'], categoryId: 'leaf' })).total, 7);
  assert.equal((await f.preview({ ...query, shelfIds: ['old'] })).total, 0);
  assert.equal((await f.preview({ ...query, until: '2026-11-24', from: '' })).total, 0);
  for (const [input, total] of [
    [{ search: '+' }, 1],
    [{ search: 'BrAnD' }, 13],
    [{ search: 'PRIVATE-TRACKING' }, 0],
    [{ search: '杯|壶' }, 0],
    [{ search: '杯|壶', mode: 'pattern' }, 12],
    [{ search: '^0{15}[12]$', mode: 'pattern', field: 'code' }, 2],
    [{ search: '^厂家a$', mode: 'pattern', field: 'supplier' }, 13],
  ]) {
    assert.equal((await f.preview(filtered(input))).total, total);
  }
  assert.equal((await f.preview({ scope: 'single', sampleId: 'sample-1' })).total, 1);
  for (const bad of [
    { scope: 'filtered' },
    { ...all, search: '杯' },
    filtered({ categoryId: 'gone' }),
    filtered({ ownerIds: ['gone'] }),
    filtered({ from: '2026-02-30' }),
    filtered({ from: '2026-11-26', until: '2026-11-25' }),
    filtered({ search: 'x', field: 'cost' }),
    filtered({ search: 'x', contact: 'a' }),
    filtered({ mode: 'pattern', search: '(?=a)' }),
    filtered({ mode: 'pattern', search: '(a)\\1' }),
    filtered({ mode: 'pattern', search: 'a'.repeat(129) }),
  ]) {
    await assert.rejects(f.preview(bad), { code: 'EXPORT_QUERY' });
  }
});

test('XLSX contains every matched row with stable order, safe strings, native quantities, dates and human-readable conditions', async () => {
  const f = fixture();
  const q = filtered({ categoryId: 'parent', shelfIds: ['s1'] });
  const result = await f.preview(q);
  assert.equal(result.total, 13);
  assert.equal(result.preview.length, 10);
  const file = await f.download(q, result.previewToken);
  assert.equal(file.count, 13);
  assert.equal(file.revision, 7);
  assert.equal(Buffer.from(file.base64, 'base64').length, file.bytes);
  execFileSync('python3', [resolve('tests/fixtures/read-sample-xlsx.py')], {
    input: Buffer.from(file.base64, 'base64'),
  });
  const journal = [...f.records.values()][0];
  assert.equal(journal.count, 13);
  assert.equal(journal.bytes, file.bytes);
  assert.equal(journal.state, 'generated');
  assert.equal(/家居|厂家|杯|PRIVATE-TRACKING/.test(JSON.stringify(journal)), false);
  assert.equal((await f.download(q, result.previewToken)).count, 13);
  assert.equal(f.records.size, 1);
  const other = { scope: 'single', sampleId: 'sample-1' };
  await assert.rejects(f.download(other, (await f.preview(other)).previewToken), { code: 'EXPORT_CONFLICT' });
});

test('onsite XLSX uses authoritative phase, unknown receipt and cumulative stock separately from available stock', async () => {
  const f = fixture(3);
  const stock = Object.assign(f.snapshot.samples[0], {
    deliveryMode: 'onsite', status: 'stored', units: [],
    onsiteProgress: { phase: 'stocked', label: '已入库', receivedQuantity: 3, stockedQuantity: 3, currentStockQuantity: 0 },
  });
  const unknown = Object.assign(f.snapshot.samples[1], {
    deliveryMode: 'onsite', status: 'onsite', units: [],
    onsiteProgress: { phase: 'needsReview', label: '待核对', receivedQuantity: null, stockedQuantity: 0, currentStockQuantity: 0 },
  });
  const q = filtered({ statuses: ['onsiteAll'] });
  const preview = await f.preview(q);
  assert.equal(preview.total, 2);
  assert.deepEqual(preview.preview.map(({ status }) => status), ['已入库', '待核对']);
  assert.equal((await f.preview(filtered({ statuses: ['stocked'] }))).total, 1);
  assert.equal((await f.preview(filtered({ statuses: ['needsReview'] }))).total, 1);
  const result = await f.download(q, preview.previewToken);
  const workbook = new excel.Workbook();
  await workbook.xlsx.load(Buffer.from(result.base64, 'base64'));
  const sheet = workbook.getWorksheet('样品明细');
  assert.equal(sheet.getCell('P1').value, '累计入库');
  assert.equal(sheet.getCell('A2').value, stock.code);
  assert.equal(sheet.getCell('K2').value, 3);
  assert.equal(sheet.getCell('O2').value, 0);
  assert.equal(sheet.getCell('P2').value, 3);
  assert.equal(sheet.getCell('A3').value, unknown.code);
  assert.equal(sheet.getCell('K3').value, null);
  assert.equal(sheet.getCell('P3').value, 0);
});

test('data, permissions, token lifetime, request collisions and row/byte caps fail closed', async () => {
  const f = fixture();
  const trial = await f.preview();
  for (const overrides of [
    { revision: 8 },
    { clock: () => f.options.clock() + 300000 },
    { secret: 'another-signer' },
  ])
    await assert.rejects(f.download(all, trial.previewToken, request, overrides), { code: 'EXPORT_STALE' });
  await assert.rejects(f.download({ scope: 'single', sampleId: 'sample-0' }, trial.previewToken), {
    code: 'EXPORT_STALE',
  });
  await assert.rejects(f.download(all, trial.previewToken, request, { current: async () => false }), {
    code: 'EXPORT_STALE',
  });
  assert.equal(f.records.size, 0);
  let confirmations = 0;
  await assert.rejects(
    f.download(all, trial.previewToken, request, { current: async () => ++confirmations === 1 }),
    { code: 'EXPORT_STALE' }
  );
  assert.equal(confirmations, 2);
  const concurrent = fixture();
  const token = (await concurrent.preview()).previewToken;
  const two = await Promise.all([concurrent.download(all, token), concurrent.download(all, token)]);
  assert.equal(two[0].fileName, two[1].fileName);
  assert.equal(concurrent.records.size, 1);
  const over = fixture(501);
  assert.equal((await over.preview()).total, 501);
  await assert.rejects(over.download(all, (await over.preview()).previewToken), { code: 'EXPORT_LIMIT' });
  const empty = fixture(0);
  await assert.rejects(empty.download(all, (await empty.preview()).previewToken), { code: 'EXPORT_LIMIT' });
  const heavy = fixture(300);
  for (const row of heavy.snapshot.samples) row.name = randomBytes(2300).toString('base64');
  await assert.rejects(heavy.download(all, (await heavy.preview()).previewToken), { code: 'EXPORT_LIMIT' });
  assert.equal(heavy.records.size, 0);
});
