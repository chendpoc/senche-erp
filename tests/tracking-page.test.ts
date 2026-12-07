/**
 * 样品详情页的物流查询回归（CDPF-26 接线批次）。
 *
 * 本批新增的页面用例按 `docs/code-style.md` 用 `.test.ts`：页面代码仍是 JS，用例通过
 * `services/mock-api` 驱动真实的 `pages/sample-detail` 定义，只伪造回包的时序。
 * 覆盖两类口径：快递签收（承运商）与仓储核收（本仓入库）各自展示；出站期间的换票、
 * 失去可见范围、成员停用、迟到失败与详情刷新为空都不让旧回包落到当前页面。
 */
type TrackingEvent = { occurredAt: string; description: string };
type TrackingResult = {
  outcome: string; source: string; queriedAt: string; lastEventAt: string | null;
  status: string; statusLabel: string; requestId: string; events: TrackingEvent[];
};
type PageSample = {
  id: string; carrier: string; trackingNo: string; logisticsVisible: boolean;
  status: string; settled: boolean; sellingPoints?: string; createdAt?: string;
  shippedAt?: string; receipt?: null;
};
type PageData = {
  sample: PageSample | null;
  tracking: TrackingResult | null;
  trackingPending: boolean;
  trackingError: string;
  trackingRetryAfter: number;
  timeline: { title: string; text?: string; time?: string }[];
  tab: string;
};
type DetailPage = {
  data: PageData;
  onLoad(options: { id: string }): void;
  refresh(): Promise<void>;
  queryTracking(): Promise<void>;
  setData(values: Record<string, unknown>): void;
};

const test = require('node:test');
const assert = require('node:assert/strict');

const scope = globalThis as unknown as Record<string, unknown>;
function harness() {
  const store = new Map<string, unknown>();
  scope.wx = {
    getStorageSync: (key: string) => structuredClone(store.get(key)),
    setStorageSync: (key: string, value: unknown) => { store.set(key, structuredClone(value)); },
    removeStorageSync: (key: string) => { store.delete(key); },
    showToast() {}, showModal() {}, showActionSheet() {},
    setNavigationBarTitle() {}, enableAlertBeforeUnload() {}, disableAlertBeforeUnload() {},
  };
  const servicePath = require.resolve('../services/mock-api');
  delete require.cache[servicePath];
  const api = require('../services/mock-api');
  const cloudPath = require.resolve('../apps/miniprogram/services/warehouse-api');
  require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: api } as unknown as NodeModule;
  const page = (): DetailPage => {
    let definition: DetailPage | undefined;
    scope.Page = (value: DetailPage) => { definition = value; };
    delete require.cache[require.resolve('../apps/miniprogram/pages/sample-detail/index')];
    require('../apps/miniprogram/pages/sample-detail/index');
    const source = definition as DetailPage;
    const instance = Object.assign({}, source) as DetailPage;
    instance.data = structuredClone(source.data);
    instance.setData = function (values: Record<string, unknown>) { Object.assign(this.data, values); };
    return instance;
  };
  return { api, page };
}

function deferred() {
  let resolve: (value: TrackingResult) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<TrackingResult>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const detailSample = (overrides: Partial<PageSample> = {}): PageSample => Object.assign({
  id: 'sample-1', carrier: '圆通速递', trackingNo: 'YT0000000000000', logisticsVisible: true,
  status: 'transit', settled: false, sellingPoints: '', createdAt: '2026-11-20 10:00:00',
  shippedAt: '2026-11-20 11:00:00', receipt: null,
}, overrides);
const detailResult = (sample: PageSample) => ({ sample, units: [], exceptions: [], receipts: [], logs: [], user: {} });
const trackResult: TrackingResult = {
  outcome: 'FOUND', source: 'provider', queriedAt: '2026-11-24T02:00:00.000Z',
  lastEventAt: '2026-11-23T21:00:00+08:00', status: 'delivered', statusLabel: '已签收', requestId: 'req-1',
  events: [{ occurredAt: '2026-11-23T21:00:00+08:00', description: '快件已签收' }],
};

async function detailPage(fixture: ReturnType<typeof harness>, box: { current: PageSample }) {
  fixture.api.getSample = async () => detailResult(box.current);
  const page = fixture.page();
  page.onLoad({ id: 'sample-1' });
  await page.refresh();
  return page;
}

test('courier delivery and warehouse receipt stay two separate rows on the detail page', async () => {
  const fixture = harness(); await fixture.api.getSnapshot(); await fixture.api.switchUser('buyer-lin');
  await fixture.api.shipSample('sample-1');
  const page = fixture.page(); page.onLoad({ id: 'sample-1' }); await page.refresh();
  page.data.tab = 'logistics';
  assert.equal(page.data.sample?.status, 'transit', '寄出后仓储口径仍是运输中');
  assert.equal(page.data.tracking, null, '未查询前不留任何轨迹');
  let calls = 0;
  fixture.api.queryTracking = async (id: string) => {
    calls += 1;
    assert.equal(id, 'sample-1');
    return trackResult;
  };
  await page.queryTracking();
  assert.equal(calls, 1);
  assert.equal(page.data.tracking?.statusLabel, '已签收');
  assert.equal(page.data.tracking?.source, 'provider');
  assert.equal(page.data.tracking?.queriedAt, '2026-11-24T02:00:00.000Z');
  assert.equal(page.data.sample?.status, 'transit');
  assert.equal(page.data.sample?.settled, false);
  assert.ok(page.data.timeline.every((row) => !String(row.title).includes('签收')), '快递签收不得写进仓储时间线');
  assert.ok(page.data.timeline.some((row) => row.title === '运输中'));
});

test('a failed courier query reports the reason and never falls back to the previous result', async () => {
  const fixture = harness(); await fixture.api.getSnapshot(); await fixture.api.switchUser('buyer-lin');
  await fixture.api.shipSample('sample-1');
  const page = fixture.page(); page.onLoad({ id: 'sample-1' }); await page.refresh();
  fixture.api.queryTracking = async () => ({
    outcome: 'FOUND', source: 'provider', queriedAt: '2026-11-24T02:00:00.000Z',
    lastEventAt: null, status: 'in_transit', statusLabel: '运输中', requestId: 'req-1', events: [],
  });
  await page.queryTracking();
  assert.equal(page.data.tracking?.statusLabel, '运输中');
  fixture.api.queryTracking = async () => { throw Object.assign(new Error('查询过于频繁，请稍后再试'), { code: 'RATE_LIMITED', retryAfterSeconds: 42 }); };
  await page.queryTracking();
  assert.equal(page.data.tracking, null, '失败后不得继续显示上一次轨迹');
  assert.equal(page.data.trackingError, '查询过于频繁，请稍后再试');
  assert.equal(page.data.trackingRetryAfter, 42);
  assert.equal(page.data.trackingPending, false);
  fixture.api.queryTracking = async () => ({
    outcome: 'NO_TRACE', source: 'provider', queriedAt: '2026-11-24T02:05:00.000Z',
    lastEventAt: null, status: 'unknown', statusLabel: '状态待确认', requestId: 'req-2', events: [],
  });
  await page.queryTracking();
  assert.equal(page.data.trackingError, '');
  assert.equal(page.data.trackingRetryAfter, 0);
  assert.equal(page.data.tracking?.statusLabel, '状态待确认');
});

test('the local prototype reports logistics as not provisioned instead of showing sample tracks', async () => {
  const fixture = harness(); await fixture.api.getSnapshot(); await fixture.api.switchUser('buyer-lin');
  await fixture.api.shipSample('sample-1');
  const page = fixture.page(); page.onLoad({ id: 'sample-1' }); await page.refresh();
  await page.queryTracking();
  assert.equal(page.data.tracking, null);
  assert.equal(page.data.trackingError, '物流服务尚未开通，请联系管理员');
  await fixture.api.switchUser('buyer-chen');
  await assert.rejects(fixture.api.queryTracking('sample-1'), /仅寄样人或管理员可查询该票物流/);
});

test('an in-flight courier reply cannot land on the page after the ticket changes', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  box.current = detailSample({ trackingNo: 'YT9999999999999' });
  await page.refresh();
  slow.resolve(trackResult);
  await pending;
  assert.equal(page.data.sample?.trackingNo, 'YT9999999999999');
  assert.equal(page.data.tracking, null, '旧票的轨迹不得显示在新运单旁边');
  assert.equal(page.data.trackingPending, false, '作废后页面要能立刻查新票');
});

test('an in-flight courier reply is dropped when handover removes the visible range', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  box.current = detailSample({ logisticsVisible: false });
  await page.refresh();
  slow.resolve(trackResult);
  await pending;
  assert.equal(page.data.sample?.logisticsVisible, false);
  assert.equal(page.data.tracking, null);
});

test('an in-flight courier reply is dropped when the member is revoked', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  fixture.api.getSample = async () => { throw Object.assign(new Error('成员已停用'), { code: 'MEMBERSHIP' }); };
  await page.refresh();
  slow.resolve(trackResult);
  await pending;
  assert.equal(page.data.sample, null);
  assert.equal(page.data.tracking, null);
});

test('a late failure after the ticket changes cannot put an error beside the new number', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  box.current = detailSample({ trackingNo: 'YT9999999999999' });
  await page.refresh();
  slow.reject(Object.assign(new Error('查询过于频繁，请稍后再试'), { code: 'RATE_LIMITED', retryAfterSeconds: 42 }));
  await pending;
  assert.equal(page.data.tracking, null);
  assert.equal(page.data.trackingError, '', '旧票的失败提示不得落到新票上');
  assert.equal(page.data.trackingRetryAfter, 0);
});

test('refreshing the same ticket keeps the in-flight query and its result', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  await page.refresh();
  slow.resolve(trackResult);
  await pending;
  assert.equal(page.data.tracking?.statusLabel, '已签收', '同一张票的刷新不得作废在途查询');
  assert.equal(page.data.trackingPending, false);
});

test('an empty detail refresh invalidates the in-flight query, clears the ticket and unlocks the page', async () => {
  const fixture = harness();
  const box = { current: detailSample() };
  const page = await detailPage(fixture, box);
  fixture.api.queryTracking = async () => trackResult;
  await page.queryTracking();
  assert.equal(page.data.tracking?.statusLabel, '已签收');

  const slow = deferred();
  fixture.api.queryTracking = () => slow.promise;
  const pending = page.queryTracking();
  assert.equal(page.data.trackingPending, true);
  fixture.api.getSample = async () => null;
  await page.refresh();
  assert.equal(page.data.sample, null);
  assert.equal(page.data.tracking, null, '刷新为空后旧轨迹必须立即清掉');
  assert.equal(page.data.trackingError, '');
  assert.equal(page.data.trackingPending, false, '在途查询作废后按钮解锁');
  slow.resolve(trackResult);
  await pending;
  assert.equal(page.data.tracking, null, '作废的在途回包不得写回页面');
  assert.equal(page.data.trackingPending, false);
});

test('the same ticket can be queried anew after an empty detail without receiving the old failure', async () => {
  const fixture = harness();
  const sample = detailSample();
  const page = await detailPage(fixture, { current: sample });
  const oldReply = deferred();
  fixture.api.queryTracking = () => oldReply.promise;
  const oldQuery = page.queryTracking();
  fixture.api.getSample = async () => null;
  await page.refresh();
  fixture.api.getSample = async () => detailResult(sample);
  await page.refresh();

  const newReply = deferred();
  fixture.api.queryTracking = () => newReply.promise;
  const newQuery = page.queryTracking();
  oldReply.reject(new Error('旧查询失败'));
  await oldQuery;
  assert.equal(page.data.trackingPending, true);
  assert.equal(page.data.trackingError, '');
  newReply.resolve(trackResult);
  await newQuery;
  assert.deepEqual(page.data.tracking, trackResult);
  assert.equal(page.data.trackingPending, false);
});

test('a settled receipt renders the receipt once in the warehouse timeline', async () => {
  const fixture = harness();
  await fixture.api.switchUser('admin');
  const page = fixture.page();
  page.onLoad({id:'sample-3'}); await page.refresh();
  const completed = page.data.timeline.filter(row => row.title === '核收已结清');
  assert.equal(completed.length,1);
  assert.match(completed[0].text || '',/累计实收/);
});
