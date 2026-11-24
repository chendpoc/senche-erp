const test = require('node:test');
const assert = require('node:assert/strict');

const runtime = globalThis as unknown as Record<string, unknown>;
const categoryEvent = (index: number) => ({ currentTarget: { dataset: { index } } });
const statusEvent = (value: number) => ({ detail: { value } });

test('buyer category draft, status, search and ownership combine and can be cleared', async () => {
  const store = new Map<string, unknown>();
  runtime.wx = {
    getStorageSync: (key: string) => store.get(key),
    setStorageSync: (key: string, value: unknown) => store.set(key, value),
    pageScrollTo() {},
  };
  const cloudApi = require.resolve('../services/warehouse-api');
  const mock = require('../services/mock-api');
  require.cache[cloudApi] = { id: cloudApi, filename: cloudApi, loaded: true, exports: mock } as NodeModule;
  let page: any;
  runtime.Page = (definition: unknown) => { page = definition; };
  require('../pages/samples/index.ts');
  page.setData = (values: Record<string, unknown>) => Object.assign(page.data, values);
  const ids = () => page.data.filtered.map((sample: { id: string }) => sample.id);

  await page.refresh();
  assert.equal(page.data.user.role, 'buyer');
  assert.equal(ids().length, 8);
  page.openCategories();
  const category = page.data.categoryOptions.findIndex((option: { label: string }) => option.label === '家居生活 / 杯壶器皿');
  assert.ok(category > 0);
  page.stageCategory(categoryEvent(category));
  assert.equal(ids().length, 8);
  page.closeCategories();
  page.openCategories();
  assert.equal(page.data.draftCategoryIndex, 0);
  page.stageCategory(categoryEvent(category));
  page.applyCategory();
  assert.deepEqual(ids(), ['sample-1', 'sample-8']);
  page.pickStatus(statusEvent(3));
  page.toggleMine();
  page.search({ detail: { value: ' 山野造物 ' } });
  assert.deepEqual(ids(), ['sample-8']);
  page.resetFilters();
  page.search({ detail: { value: 'SF1438926057836' } });
  assert.deepEqual(ids(), []);
  page.search({ detail: { value: 'SF1438926057891' } });
  assert.deepEqual(ids(), ['sample-8']);
  page.resetFilters();
  assert.equal(ids().length, 8);
  assert.equal(page.data.statusIndex, 0);
  assert.equal(page.data.hasFilters, false);

  page.changeTab({ currentTarget: { dataset: { tab: 'workbench' } } });
  page.showStatus({ currentTarget: { dataset: { status: 'pending' } } });
  assert.equal(page.data.tab, 'library');
  assert.equal(page.data.statusIndex, 1);
});

test('compact card labels actual receipt and handles short settlement and multiple shelves', () => {
  let card: any;
  runtime.Component = (definition: unknown) => { card = definition; };
  require('../components/sample-card/index.ts');
  card.setData = (values: Record<string, unknown>) => Object.assign(card.data, values);

  const stored = {
    status: 'stored',
    statusLabel: '核收结算',
    receipt: {},
    arrivalSummary: { actualArrivalQty: 2, declaredQty: 2, closedShortageQty: null },
    units: [{ status: 'stored', shelfName: 'A-01' }, { status: 'voided', shelfName: 'B-01' }],
  };
  const show = (sample: unknown, compact = true) => card.observers['sample, compact'].call(card, sample, compact);
  show(stored);
  assert.equal(card.data.compactStatus, '已签收入库');
  assert.equal(card.data.shelfText, '货位：A-01');
  card.methods.imageError.call(card);
  assert.equal(card.data.imageFailed, true);

  show({ ...stored, arrivalSummary: { actualArrivalQty: 1, declaredQty: 2, closedShortageQty: 1 } });
  assert.equal(card.data.imageFailed, false);
  assert.equal(card.data.compactStatus, '核收结算');
  show({ ...stored, units: [...stored.units, { status: 'stored', shelfName: 'B-01' }] });
  assert.equal(card.data.shelfText, '多货位 · 查看详情');
  show({ ...stored, units: [] });
  assert.equal(card.data.shelfText, '');
  assert.equal(card.data.compactStatus, '核收结算');
});
