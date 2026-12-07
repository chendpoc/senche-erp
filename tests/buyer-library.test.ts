const test = require('node:test');
const assert = require('node:assert/strict');

const runtime = globalThis as unknown as Record<string, unknown>;
const categoryEvent = (index: number) => ({ currentTarget: { dataset: { index } } });
const statusEvent = (value: number) => ({ detail: { value } });

type PageData = {
  user: { role: string };
  filtered: { id: string }[];
  categoryOptions: { label: string }[];
  draftCategoryIndex: number;
  categoryColumns: { parent: number; active: number; choices: { index: number; label: string }[] }[];
  emptySummary: string;
  statusIndex: number;
  hasFilters: boolean;
  tab: string;
};
type BuyerPage = {
  data: PageData;
  setData(values: Partial<PageData>): void;
  refresh(): Promise<void>;
  openCategories(): void;
  stageCategory(event: ReturnType<typeof categoryEvent>): void;
  closeCategories(): void;
  applyCategory(): void;
  pickStatus(event: ReturnType<typeof statusEvent>): void;
  pickRelation(event: ReturnType<typeof statusEvent>): void;
  search(event: { detail: { value: string } }): void;
  resetFilters(): void;
  changeTab(event: { currentTarget: { dataset: { tab: string } } }): void;
  showStatus(event: { currentTarget: { dataset: { status: string } } }): void;
};

type Card = {
  data: { compactStatus: string; shelfText: string; imageFailed: boolean; imageSrc: string };
  setData(values: Partial<Card['data']>): void;
  observers: { 'sample, compact': (sample: unknown, compact: boolean) => void };
  methods: { imageError: (event: { currentTarget: { dataset: { src: string } } }) => void };
};

test('buyer category draft, status, search and ownership combine and can be cleared', async () => {
  const store = new Map<string, unknown>();
  runtime.wx = {
    getStorageSync: (key: string) => store.get(key),
    setStorageSync: (key: string, value: unknown) => store.set(key, value),
    pageScrollTo() {},
  };
  const cloudApi = require.resolve('../apps/miniprogram/services/warehouse-api');
  const mock = require('../services/mock-api');
  require.cache[cloudApi] = { id: cloudApi, filename: cloudApi, loaded: true, exports: mock } as NodeModule;
  let page!: BuyerPage;
  runtime.Page = (definition: BuyerPage) => { page = definition; };
  require('../apps/miniprogram/pages/samples/index.ts');
  page.setData = (values: Record<string, unknown>) => Object.assign(page.data, values);
  const ids = () => page.data.filtered.map((sample) => sample.id);

  await page.refresh();
  assert.equal(page.data.user.role, 'buyer');
  assert.equal(ids().length, 5);
  assert.ok(!ids().includes('sample-2'));
  page.openCategories();
  const category = page.data.categoryOptions.findIndex((option) => option.label === '家居生活 / 杯壶器皿');
  assert.ok(category > 0);
  const parent = page.data.categoryOptions.findIndex((option) => option.label === '家居生活');
  page.stageCategory(categoryEvent(parent));
  assert.equal(page.data.categoryColumns[1].parent, parent);
  assert.ok(page.data.categoryColumns[1].choices.some((child) => child.index === category && child.label === '杯壶器皿'));
  const opts = page.data.categoryOptions as { id: string; label: string; parentId: string; name: string; path: string[] }[];
  const deep = opts.length;
  const leaf = deep + 1;
  opts.push({ id: 'ceramic', label: '陶瓷杯', name: '陶瓷杯', parentId: opts[category].id, path: [...opts[category].path, '陶瓷杯'] },
    { id: 'mug', label: '马克杯', name: '马克杯', parentId: 'ceramic', path: [...opts[category].path, '陶瓷杯', '马克杯'] });
  page.stageCategory(categoryEvent(leaf));
  assert.deepEqual(page.data.categoryColumns.map(column => column.parent), [parent, category, deep]);
  assert.deepEqual(page.data.categoryColumns.map(column => column.active), [category, deep, leaf]);
  page.stageCategory(categoryEvent(category));
  assert.deepEqual(page.data.categoryColumns.map(column => column.parent), [0, parent, category]);
  assert.equal(ids().length, 5);
  assert.ok(!ids().includes('sample-2'));
  page.closeCategories();
  page.openCategories();
  assert.equal(page.data.draftCategoryIndex, 0);
  assert.deepEqual(page.data.categoryColumns.map(column => column.parent), [0]);
  page.stageCategory(categoryEvent(category));
  page.applyCategory();
  assert.deepEqual(ids(), ['sample-1', 'sample-8']);
  page.pickStatus(statusEvent(3));
  page.pickRelation(statusEvent(2));
  page.search({ detail: { value: ' 山野造物 ' } });
  assert.deepEqual(ids(), ['sample-8']);
  page.search({ detail: { value: ' 不存在的杯子 ' } });
  assert.deepEqual(ids(), []);
  assert.equal(page.data.emptySummary, '分类「家居生活 / 杯壶器皿」、状态「已入库」、我负责的，未找到匹配「不存在的杯子」的样品记录（共 0 条）');
  page.resetFilters();
  page.search({ detail: { value: 'SF1438926057836' } });
  assert.deepEqual(ids(), []);
  page.search({ detail: { value: 'SF1438926057891' } });
  assert.deepEqual(ids(), ['sample-8']);
  page.resetFilters();
  assert.equal(ids().length, 5);
  assert.ok(!ids().includes('sample-2'));
  assert.equal(page.data.statusIndex, 0);
  assert.equal(page.data.hasFilters, false);

  page.changeTab({ currentTarget: { dataset: { tab: 'workbench' } } });
  page.showStatus({ currentTarget: { dataset: { status: 'pending' } } });
  assert.equal(page.data.tab, 'library');
  assert.equal(page.data.statusIndex, 1);
});

test('compact card labels actual receipt and handles short settlement and multiple shelves', () => {
  let card!: Card;
  runtime.Component = (definition: Card) => { card = definition; };
  require('../apps/miniprogram/components/sample-card/index.ts');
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
  const fail = (src: string) => card.methods.imageError.call(card, { currentTarget: { dataset: { src } } });
  show({ ...stored, images: ['cloud://private'], thumbnailUrl: 'https://example.test/signed' });
  assert.equal(card.data.imageSrc, 'https://example.test/signed');
  fail('https://example.test/expired');
  assert.equal(card.data.imageFailed, false);
  fail(card.data.imageSrc);
  assert.equal(card.data.imageFailed, true);

  show({ ...stored, arrivalSummary: { actualArrivalQty: 1, declaredQty: 2, closedShortageQty: 1 } });
  assert.equal(card.data.imageFailed, false);
  assert.equal(card.data.compactStatus, '核收结算');
  show({ ...stored, units: [...stored.units, { status: 'stored', shelfName: 'B-01' }] });
  assert.equal(card.data.shelfText, '多货位 · 查看详情');
  show({ ...stored, units: [] });
  assert.equal(card.data.shelfText, '');
  assert.equal(card.data.compactStatus, '核收结算');
  show({ images: ['wxfile://local-demo.jpg'] }, false);
  assert.equal(card.data.imageSrc, 'wxfile://local-demo.jpg');
  fail(card.data.imageSrc);
  assert.equal(card.data.imageFailed, true);
  show({ images: ['cloud://other-bucket/file.jpg'] }, false);
  assert.equal(card.data.imageSrc, '');
  assert.equal(card.data.imageFailed, false);
  show({ images: ['https://untrusted.test/image'], thumbnailUrl: '' });
  assert.equal(card.data.imageSrc, '');
});
