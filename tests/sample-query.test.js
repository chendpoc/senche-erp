const test = require('node:test');
const assert = require('node:assert/strict');

const warehouse = require('../apps/miniprogram/services/warehouse-api');
const queryPath = require.resolve('../apps/miniprogram/pages/sample-query/index');
const select = (value) => ({ detail: { value } });
const tap = (id) => ({ currentTarget: { dataset: { id } } });
const ids = (page) => page.data.cards.map(({ id }) => id);
const SAMPLE_QR = 'SENCHE:SQ1:0123456789abcdef0123456789abcdef';

function fixture() {
  return {
    user: { id: 'admin', role: 'admin' },
    shelves: [{ id: 'a', name: 'A-01' }, { id: 'b', name: 'B-02' }],
    samples: [
      {
        id: 's/1?x=y', code: 'YP-100', typeCode: 'LX-100', name: '咖啡礼盒', brand: 'Roast Lab',
        supplier: '东城供方', ownerId: 'lin', ownerName: '陈晨', status: 'transit', trackingNo: 'SF100',
        stockQuantity: 2, logisticsVisible: true,
        units: [{ id: 'u1', code: 'U-ABC', status: 'stored', shelfId: 'a' },
          { id: 'u2', code: 'U-DEF', status: 'stored', shelfId: 'b' }],
      },
      {
        id: '2', code: 'YP-200', name: '咖啡试饮装', ownerId: 'mei', ownerName: '陈晨', status: 'transit',
        stockQuantity: 1, trackingNo: 'SF200', logisticsVisible: true,
        units: [{ id: 'u3', code: 'U-GHI', status: 'stored', shelfId: 'a' }],
      },
      {
        id: '3', code: 'YP-300', name: '咖啡量勺', ownerId: 'lin', ownerName: '陈晨', status: 'stored',
        receipt: { shelfId: 'a' }, units: [{ id: 'u4', status: 'returned', shelfId: 'a' }],
      },
    ],
    archivedSamples: [{
      id: '4', code: 'YP-400', name: '咖啡样品旧档', ownerId: 'mei', ownerName: '陈晨', status: 'stored',
      stockQuantity: 1, units: [{ id: 'u5', code: 'U-OLD', status: 'stored', shelfId: 'a' }],
    }],
  };
}

function harness(t, read, remote = false) {
  const navigations = [];
  const toasts = [];
  let camera;
  let refreshEnds = 0;
  const oldPage = global.Page;
  const oldWx = global.wx;
  let definition;
  global.Page = (value) => { definition = value; };
  global.wx = {
    navigateTo: ({ url }) => navigations.push(url),
    showToast: ({ title }) => toasts.push(title),
    scanCode: (options) => { camera = options; },
    stopPullDownRefresh: () => { refreshEnds += 1; },
  };
  const previousCloud = warehouse.isCloud;
  warehouse.isCloud = remote;
  t.after(() => { warehouse.isCloud = previousCloud; });
  t.mock.method(warehouse, 'getSnapshot', read);
  const audit = t.mock.method(warehouse, 'recordCameraScan', async () => ({}));
  t.after(() => {
    global.Page = oldPage;
    global.wx = oldWx;
    delete require.cache[queryPath];
  });
  require(queryPath);
  const page = {
    ...definition,
    data: structuredClone(definition.data),
    setData(values) { Object.assign(this.data, structuredClone(values)); },
  };
  page.onLoad();
  return { page, navigations, toasts, audit, camera: () => camera, refreshEnds: () => refreshEnds };
}

test('quick search uses signed thumbnails and ignores stale image errors after refreshing', async (t) => {
  let url = 'https://example.test/old';
  const { page } = harness(t, async (options) => {
    assert.deepEqual(options, { thumbnails: true });
    const snapshot = fixture();
    Object.assign(snapshot.samples[0], { images: ['cloud://private/image'], thumbnailUrl: url });
    snapshot.samples[1].images = ['cloud://private/no-signature'];
    snapshot.samples[2].images = ['/assets/local-fixture.jpg'];
    return snapshot;
  });
  await page.onShow();
  assert.deepEqual(page.data.cards.map((card) => card.image), [url, '', '/assets/local-fixture.jpg']);
  const fail = (src) => page.onThumbnailError({ currentTarget: { dataset: { id: 's/1?x=y', src } } });
  const oldUrl = url;
  url = 'https://example.test/new';
  await page.onShow();
  fail(oldUrl);
  assert.equal(page.data.cards[0].image, url);
  fail(url);
  assert.equal(page.data.cards[0].image, '');
});

test('keywords are trimmed and support case-insensitive identifiers, brand and supplier', async (t) => {
  const { page } = harness(t, async () => fixture());
  await page.onShow();
  for (const term of [' 咖啡礼盒 ', ' yp-100 ', 'lx-100', 'RoAsT', '东城', 'u-abc', 'sf100']) {
    page.onKeywordChange(select(term));
    assert.deepEqual(ids(page), ['s/1?x=y'], term);
  }
  page.onKeywordChange(select(''));
  assert.deepEqual(ids(page), ['s/1?x=y', '2', '3']);
  assert.equal(page.data.isFiltered, false);
});

test('keyword, state, current stored shelf and owner ID combine by intersection', async (t) => {
  const { page } = harness(t, async () => fixture());
  await page.onShow();
  page.onKeywordChange(select('咖啡'));
  page.onStatusChange(select('2'));
  page.onShelfChange(select('1'));
  assert.deepEqual(ids(page), ['s/1?x=y', '2']);
  assert.deepEqual(page.data.ownerOptions.slice(1).map(({ label }) => label), ['陈晨（lin）', '陈晨（mei）']);
  page.onOwnerChange(select('1'));
  assert.deepEqual(ids(page), ['s/1?x=y']);
  assert.equal(page.data.cards[0].locations, 'A-01');
  assert.equal(page.data.cards[0].stock, 1);

  page.onStatusChange(select('3'));
  assert.deepEqual(ids(page), []);
  assert.equal(page.data.state, 'ready');
  assert.equal(page.data.isFiltered, true);
  page.resetFilters();
  assert.deepEqual(ids(page), ['s/1?x=y', '2', '3']);
  assert.deepEqual([page.data.statusIndex, page.data.shelfIndex, page.data.ownerIndex], [0, 0, 0]);
});

test('quick search filters onsite phases, displays confirmed quantities, and keeps current stock separate', async (t) => {
  const snapshot = fixture();
  const first = snapshot.samples[0];
  const onsite = (id, phase, label, receivedQuantity, stockedQuantity, status = 'onsite') => ({
    ...first, id, name: id, code: id, deliveryMode: 'onsite', status, units: [], stockQuantity: 0, statusLabel: '旧显示',
    onsiteProgress: { phase, label, receivedQuantity, stockedQuantity, currentStockQuantity: 0 },
  });
  snapshot.samples.push(
    { ...first, id: '现场旧档', status: 'onsite', units: [] },
    onsite('现场待收', 'awaitingReceipt', '待管理员收样', null, 0),
    onsite('现场待入', 'awaitingStock', '已收样，未入库', 3, 0),
    onsite('现场异常', 'needsReview', '待核对', null, 0),
    onsite('现场已入', 'stocked', '已入库', 3, 3, 'stored'),
  );
  const { page } = harness(t, async () => snapshot);
  await page.onShow();
  function status(value) {
    page.onStatusChange(select(page.data.statusOptions.findIndex(option => option.value === value)));
  }
  status('onsiteAll');
  assert.deepEqual(ids(page), ['现场旧档', '现场待收', '现场待入', '现场异常', '现场已入']);
  status('awaitingReceipt');
  assert.deepEqual(ids(page), ['现场旧档', '现场待收']);
  status('awaitingStock');
  assert.deepEqual(ids(page), ['现场待入']);
  status('needsReview');
  assert.equal(page.data.cards[0].onsiteQuantities, '本批实收 — · 累计入库 0 件');
  status('stocked');
  assert.deepEqual(ids(page), ['现场已入']);
  assert.equal(page.data.cards[0].statusLabel, '已入库');
  assert.equal(page.data.cards[0].onsiteQuantities, '本批实收 3 件 · 累计入库 3 件');
  assert.equal(page.data.cards[0].stock, 0);
});

test('admin can find archived stock by shelf or exact code but not by a broad keyword', async (t) => {
  const { page } = harness(t, async () => fixture());
  await page.onShow();
  page.onKeywordChange(select('咖啡'));
  assert.ok(!ids(page).includes('4'));
  page.onShelfChange(select('1'));
  assert.deepEqual(ids(page), ['s/1?x=y', '2', '4']);
  assert.equal(page.data.cards.at(-1).archived, true);
  page.resetFilters();
  page.onKeywordChange(select(' u-old '));
  assert.deepEqual(ids(page), ['4']);
});

for (const role of ['buyer', 'internalBuyer']) test(`${role} sees server-visible summaries without archived results or hidden tracking`, async (t) => {
  const snapshot = fixture();
  snapshot.user = { id: 'lin', role };
  snapshot.samples[1].logisticsVisible = false;
  const { page } = harness(t, async () => snapshot);
  await page.onShow();
  page.onKeywordChange(select('yp-200'));
  assert.deepEqual(ids(page), ['2']);
  assert.equal('trackingNo' in page.data.cards[0], false);
  for (const term of ['sf200', 'yp-400']) {
    page.onKeywordChange(select(term));
    assert.deepEqual(ids(page), []);
  }
  page.onKeywordChange(select('sf100'));
  assert.deepEqual(ids(page), ['s/1?x=y']);
});

test('only displayed cards navigate to the existing read route with an encoded sample ID', async (t) => {
  const { page, navigations } = harness(t, async () => fixture());
  await page.onShow();
  page.onKeywordChange(select('YP-100'));
  page.onCardTap(tap('2'));
  page.onCardTap(tap('s/1?x=y'));
  page.onHide();
  page.onCardTap(tap('s/1?x=y'));
  assert.deepEqual(navigations, ['/pages/sample-detail/index?id=s%2F1%3Fx%3Dy']);
});

test('camera and manual input share the resolver for sample, unit, shelf and type labels', async (t) => {
  const snapshot = fixture();
  snapshot.types = [{ id: 't1', name: '咖啡礼盒' }];
  snapshot.samples[0].typeId = 't1';
  snapshot.samples[1].typeId = 't1';
  const { page, navigations, toasts, camera } = harness(t, async () => snapshot);
  const resolved = {
    'SENCHE:SAMPLE:YP-100': { kind: 'sample', sampleId: 's/1?x=y' },
    'U-ABC': { kind: 'unit', sampleId: 's/1?x=y', unitId: 'u1' },
    'senche://shelf/a': { kind: 'shelf', shelfId: 'a', samples: [{ id: 's/1?x=y' }, { id: '4' }, { id: '999' }] },
    'LX-100': { kind: 'type', typeId: 't1', samples: [{ id: 's/1?x=y' }] },
  };
  t.mock.method(warehouse, 'resolveCode', async (code) => resolved[code] ?? null);
  await page.onShow();
  page.scanCode();
  assert.equal(page.data.scanPending, true);
  await camera().success({ result: 'SENCHE:SAMPLE:YP-100' });
  page.scanCode();
  camera().fail({ errMsg: 'scanCode:fail cancel' });
  assert.equal(page.data.manualOpen, false);
  assert.deepEqual(toasts, []);
  page.scanCode();
  camera().fail({ errMsg: 'scanCode:fail camera denied' });
  assert.equal(page.data.manualOpen, true);
  page.onManualChange(select(' U-ABC '));
  await page.submitManual();
  assert.deepEqual(navigations, [
    '/pages/sample-detail/index?id=s%2F1%3Fx%3Dy',
    '/pages/sample-detail/index?id=s%2F1%3Fx%3Dy&unitId=u1',
  ]);
  assert.equal(page.data.manualOpen, false);

  await page.resolveAndOpen('senche://shelf/a');
  assert.deepEqual(ids(page), ['s/1?x=y', '4']);
  assert.equal(page.data.cards[0].stock, 1);
  page.onKeywordChange(select('咖啡'));
  assert.deepEqual(ids(page), ['s/1?x=y', '4']);
  await page.resolveAndOpen('LX-100');
  assert.deepEqual(ids(page), ['s/1?x=y']);
  assert.equal(page.data.typeLabel, '咖啡礼盒');
  page.clearType();
  assert.deepEqual(ids(page), ['s/1?x=y', '2', '3']);
});

test('scan rejects inaccessible records and ignores the response after leaving the page', async (t) => {
  const snapshot = { ...fixture(), user: { id: 'lin', role: 'buyer' } };
  const { page, navigations, toasts } = harness(t, async () => snapshot);
  let complete;
  t.mock.method(warehouse, 'resolveCode', (code) => code === 'U-OLD'
    ? Promise.resolve({ kind: 'unit', sampleId: '4', unitId: 'u5' })
    : new Promise((resolve) => { complete = resolve; }));
  await page.onShow();
  await page.resolveAndOpen('U-OLD');
  assert.deepEqual(toasts, ['未找到可查看的记录']);
  const read = page.resolveAndOpen('U-ABC');
  page.onHide();
  await page.onShow();
  complete({ kind: 'unit', sampleId: 's/1?x=y', unitId: 'u1' });
  await read;
  assert.deepEqual(navigations, []);
  assert.equal(page.data.scanPending, false);
});

test('camera and manual sample QR open the authorized sample outside the snapshot and filters', async (t) => {
  const { page, navigations, toasts, audit, camera } = harness(t, async () => fixture());
  const resolveCode = t.mock.method(warehouse, 'resolveCode', async () => ({ kind: 'sample', sampleId: 'new/4?x=y' }));
  await page.onShow();
  page.onKeywordChange(select('no results'));
  assert.deepEqual(ids(page), []);
  assert.equal(page._scope.byId.has('new/4?x=y'), false);

  page.scanCode();
  await camera().success({ result: SAMPLE_QR });
  page.openManual();
  page.onManualChange(select(` ${SAMPLE_QR} `));
  await page.submitManual();

  assert.deepEqual(resolveCode.mock.calls.map(({ arguments: args }) => args), [[SAMPLE_QR], [SAMPLE_QR]]);
  assert.equal(audit.mock.callCount(), 1);
  assert.deepEqual(audit.mock.calls[0].arguments.slice(0, 3), ['sample','new/4?x=y',page._scope.user.id]);
  assert.deepEqual(navigations, [
    '/pages/sample-detail/index?id=new%2F4%3Fx%3Dy',
    '/pages/sample-detail/index?id=new%2F4%3Fx%3Dy',
  ]);
  assert.equal(page.data.filters.keyword, 'no results');
  assert.equal(page.data.manualOpen, false);
  assert.equal(page.data.scanPending, false);
  assert.deepEqual(toasts, []);
});

test('a denied or unexpected sample QR response never opens detail or changes the list', async (t) => {
  const snapshot = { ...fixture(), user: { id: 'lin', role: 'buyer' } };
  snapshot.samples[0].code = SAMPLE_QR;
  const { page, navigations, toasts, camera } = harness(t, async () => snapshot);
  let result = null;
  const resolveCode = t.mock.method(warehouse, 'resolveCode', async () => result);
  await page.onShow();
  page.onShelfChange(select('1'));
  page.scanCode();
  await camera().success({ result: SAMPLE_QR });
  page.openManual();
  page.onManualChange(select(SAMPLE_QR));
  for (const response of [null, { kind: 'unit', sampleId: 's/1?x=y', unitId: 'u1' }, { kind: 'sample', sampleId: '' }]) {
    result = response;
    await page.submitManual();
  }

  assert.equal(resolveCode.mock.callCount(), 4);
  assert.deepEqual(navigations, []);
  assert.deepEqual(toasts, Array(4).fill('未找到可查看的记录'));
  assert.equal(page.data.filters.shelf, 'a');
  assert.equal(page.data.manualOpen, true);
  assert.equal(page.data.scanPending, false);
});

test('malformed sample QR and unsupported versions do not enter the legacy resolver', async (t) => {
  const { page, navigations, toasts } = harness(t, async () => fixture());
  const resolveCode = t.mock.method(warehouse, 'resolveCode', async () => ({ kind: 'sample', sampleId: '2' }));
  await page.onShow();
  page.openManual();
  for (const code of ['SENCHE:SQ1:YP-100', SAMPLE_QR.replace('SQ1', 'SQ2'), SAMPLE_QR.toLowerCase()]) {
    page.onManualChange(select(code));
    await page.submitManual();
  }

  assert.equal(resolveCode.mock.callCount(), 0);
  assert.deepEqual(navigations, []);
  assert.deepEqual(toasts, Array(3).fill('未找到可查看的记录'));
});

test('sample QR manual input can retry a network error and stops when membership is revoked', async (t) => {
  const revoked = Object.assign(new Error('inactive'), { code: 'MEMBERSHIP' });
  let failure = new Error('offline');
  const { page, navigations, toasts } = harness(t, async () => {
    if (failure === revoked) throw revoked;
    return fixture();
  });
  const resolveCode = t.mock.method(warehouse, 'resolveCode', async () => { throw failure; });
  await page.onShow();
  page.openManual();
  page.onManualChange(select(SAMPLE_QR));
  await page.submitManual();
  assert.deepEqual(toasts, ['查询失败，请重试']);
  assert.equal(page.data.manualCode, SAMPLE_QR);
  assert.equal(page.data.scanPending, false);

  failure = revoked;
  await page.submitManual();
  await page.submitManual();
  assert.equal(resolveCode.mock.callCount(), 2);
  assert.equal(page.data.state, 'access');
  assert.deepEqual(ids(page), []);
  assert.deepEqual(navigations, []);
});

test('sample QR response is ignored after the page is hidden', async (t) => {
  const { page, navigations, toasts, camera } = harness(t, async () => fixture());
  let complete;
  t.mock.method(warehouse, 'resolveCode', () => new Promise((resolve) => { complete = resolve; }));
  await page.onShow();
  page.scanCode();
  const scan = camera().success({ result: SAMPLE_QR });
  assert.equal(page.data.scanPending, true);
  page.onHide();
  await page.onShow();
  complete({ kind: 'sample', sampleId: 'new' });
  await scan;

  assert.deepEqual(navigations, []);
  assert.deepEqual(toasts, []);
  assert.equal(page.data.scanPending, false);
});

test('read failures clear prior results and access refusal differs from a successful empty snapshot', async (t) => {
  let next = async () => fixture();
  const { page, refreshEnds } = harness(t, () => next());
  await page.onShow();
  assert.ok(page.data.cards.length);
  next = async () => { throw new Error('offline'); };
  await page.onPullDownRefresh();
  assert.equal(refreshEnds(), 1);
  assert.equal(page.data.state, 'error');
  assert.deepEqual(ids(page), []);

  next = async () => { throw Object.assign(new Error('inactive'), { code: 'MEMBERSHIP' }); };
  await page.loadSnapshot();
  assert.equal(page.data.state, 'access');
  assert.deepEqual(page.data.ownerOptions, []);
  next = async () => ({ user: { id: 'lin', role: 'buyer' }, samples: [] });
  await page.loadSnapshot();
  assert.equal(page.data.state, 'ready');
  assert.deepEqual(ids(page), []);
  assert.equal(page.data.isFiltered, false);
});

test('return refresh preserves current filters for the same identity and discards old responses', async (t) => {
  let next = async () => fixture();
  const { page } = harness(t, () => next());
  await page.onShow();
  page.onShelfChange(select('1'));
  page.onOwnerChange(select('2'));
  page.onHide();
  await page.onShow();
  assert.deepEqual(ids(page), ['2', '4']);

  let complete;
  next = () => new Promise((resolve) => { complete = resolve; });
  const prior = page.onShow();
  page.onHide();
  next = async () => ({ ...fixture(), user: { id: 'lin', role: 'buyer' } });
  await page.onShow();
  complete(fixture());
  await prior;
  assert.deepEqual(ids(page), ['s/1?x=y', '2', '3']);
  assert.equal(page.data.isFiltered, false);
});

test('camera scan waits for audit confirmation and keeps a failed record out of the detail path', async (t) => {
  const {page,audit,camera,navigations,toasts} = harness(t,async () => fixture());
  t.mock.method(warehouse,'resolveCode',async () => ({kind:'sample',sampleId:'s/1?x=y'}));
  audit.mock.mockImplementation(async () => { throw new Error('未确认'); });
  await page.onShow();
  page.scanCode();
  await camera().success({result:SAMPLE_QR});
  assert.deepEqual(navigations,[]);
  assert.deepEqual(toasts,['扫码记录未确认，请重新扫码']);
  assert.equal(page.data.scanPending,false);
});

test('native scanner return waits for foreground admission and discards the result if the member was revoked', async (t) => {
  let read = async () => fixture();
  const { page, navigations, audit, camera } = harness(t, () => read());
  const resolve = t.mock.method(warehouse, 'resolveCode', async () => ({ kind: 'sample', sampleId: 'new' }));
  await page.onShow();
  page.scanCode();
  page.onHide();
  await camera().success({ result: SAMPLE_QR });
  assert.equal(resolve.mock.callCount(), 0);
  await page.onShow();
  assert.deepEqual(navigations, ['/pages/sample-detail/index?id=new']);
  assert.equal(audit.mock.callCount(), 1);

  page.scanCode();
  page.onHide();
  let reject;
  read = () => new Promise((_, fail) => { reject = fail; });
  const returning = page.onShow();
  await camera().success({ result: SAMPLE_QR });
  reject(Object.assign(new Error('邀请准入已失效'), { code: 'INVITE_REQUIRED' }));
  await returning;
  assert.equal(page.data.state, 'access');
  assert.equal(resolve.mock.callCount(), 1);
  assert.equal(audit.mock.callCount(), 1);
});

test('receipt QR opens the exact receipt even beyond the loaded sample list', async (t) => {
  const { page, camera, navigations } = harness(t, async () => fixture());
  t.mock.method(warehouse, 'resolveCode', async () => ({
    kind: 'sample', sampleId: 'another', resolved: { kind: 'receipt', receiptBatchId: 'batch-2' },
  }));
  await page.onShow();
  page.scanCode();
  await camera().success({ result: 'senche://receipt/batch-2' });
  assert.deepEqual(navigations, ['/pages/sample-detail/index?id=another&receiptId=batch-2']);
});

test('selection stage and inventory filters are independent and match the displayed labels', async (t) => {
  const snapshot = fixture();
  Object.assign(snapshot.samples[0], { selectionLabel: '待上会', inventoryStatus: 'stored' });
  Object.assign(snapshot.samples[1], { selectionLabel: '待上会', inventoryStatus: 'not_stocked' });
  Object.assign(snapshot.samples[2], { selectionStage: 'N4_CONFIRM_MEETING', selectionLabel: '待确认上会', inventoryStatus: 'stored' });
  const { page } = harness(t, async () => snapshot);
  await page.onShow();
  page.onStageChange(select(page.data.stageOptions.findIndex(option => option.value === '待上会')));
  assert.deepEqual(ids(page), ['s/1?x=y', '2']);
  page.onStatusChange(select(page.data.statusOptions.findIndex(option => option.value === 'stored')));
  assert.deepEqual(ids(page), ['s/1?x=y']);
  assert.equal(page.data.cards[0].stageLabel, '待上会');
  assert.equal(page.data.cards[0].statusLabel, '已入库');
  page.onStageChange(select(page.data.stageOptions.findIndex(option => option.value === '初筛通过')));
  assert.deepEqual(ids(page), ['3']);
  assert.equal(page.data.cards[0].stageLabel, '初筛通过');
});


test('cloud quick query submits only completed input to the API and paginates returned matches', async t => {
  const options = { user: { id:'admin', role:'admin' }, categories: [], shelves: [], owners: [] };
  const requests = [];
  t.mock.method(warehouse, 'quickQueryOptions', async () => options);
  t.mock.method(warehouse, 'querySamples', async (filters, page) => {
    requests.push({ filters: { ...filters }, page });
    return { samples: [{ id: 'query-' + page, name: '茶杯', code: 'QC-' + page, inventoryStatus: 'stored' }], hasMore: page === 1 };
  });
  const { page } = harness(t, async () => { throw new Error('must not load all samples'); }, true);
  await page.onShow();
  page.onKeywordChange(select('茶'));
  page.onKeywordChange(select('茶杯'));
  page.onStageChange(select(page.data.stageOptions.findIndex(option => option.value === 'meeting:returned')));
  assert.deepEqual(requests, []);
  await page.submitQuery(select('茶杯'));
  assert.equal(requests[0].filters.keyword, '茶杯');
  assert.equal(requests[0].filters.stage, 'meeting:returned');
  assert.deepEqual(ids(page), ['query-1']);
  await page.onReachBottom();
  assert.deepEqual(requests.map(call => call.page), [1, 2]);
  assert.deepEqual(ids(page), ['query-1','query-2']);
});

test('quick query service sends filters and eliminated outcome directly to the authorized API', async t => {
  const server = require('../apps/miniprogram/services/server-api.ts');
  t.mock.method(server, 'hasPerm', () => true);
  const calls = [];
  t.mock.method(server, 'call', async path => { calls.push(path); return { rows: [], hasMore: false }; });
  await warehouse.querySamples({keyword:'水杯',stage:'meeting:returned',status:'stored',shelf:'s1',owner:'u1'}, 2);
  const path = new URL('https://test.invalid/' + calls[0]);
  assert.equal(path.pathname, '/samples');
  assert.deepEqual(Object.fromEntries(path.searchParams), {page:'2',pageSize:'50',keyword:'水杯',inventoryStatus:'stored',stageLabel:'meeting:returned',shelfId:'s1',ownerId:'u1'});
  await warehouse.querySamples({keyword:'',stage:'meeting:eliminated'}, 1);
  assert.match(calls.at(-1), /^samples\/pool\?/);
});
