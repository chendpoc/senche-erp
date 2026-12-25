const test = require('node:test');
const assert = require('node:assert/strict');

test('云样品库每页一次样品读取，搜索覆盖未加载页，我的按需读取统计并保留分页', async () => {
  const runtime = globalThis as unknown as Record<string, unknown>;
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  const rows = Array.from({ length: 13 }, (_, n) => ({
    id: 's' + n, name: '样品' + n, receivedQuantity: 1, stockByShelf: [], categoryId: 'cat', status: 'stored',
  }));
  const requests: string[] = [];
  function labels(items: typeof rows) {
    return Object.fromEntries(items.map(r => [r.id, { missing: 1, decisions: {}, stock: 0 }]));
  }
  let rotateOnLogin = false;
  let sessions = 0;
  let profiles = 0;
  let revision = 0;
  let delayedCounts: Promise<{ mine: number; submitted: number }> | undefined;
  const slow = Promise.withResolvers<void>();
  const server = {
    sessionReady: () => rotateOnLogin, lookupRevision: () => revision, isCloud: true, startSession: async () => { sessions++; if (rotateOnLogin) { await Promise.resolve(); revision++; } }, currentUser: () => ({ id: 'u' }), roleIds: () => ['warehouse_manager'],
    hasPerm: (code: string) => ['audit:log:view', 'sample:record:create', 'sample:record:delete'].includes(code), permissions: () => [],
    async call(route: string) {
      if (route === 'me/profile') { profiles++; return { complete: true }; }
      requests.push(route);
      if (route.startsWith('samples')) {
        return { rows: route.startsWith('samples/pool') ? [] : rows };
      }
      return { rows: [] };
    },
    async callAction(action: string, [{ dossier }]: { dossier: { view: string; page: number; q: string } }[]) {
      if (action === 'workbench.profile.get') {
        requests.push(action);
        return delayedCounts || { mine: 9, submitted: 13 };
      }
      assert.equal(action, 'workflow.currentNode');
      requests.push(dossier.view);
      if (dossier.q === '样品3') await slow.promise;
      const hits = rows.filter(row => !dossier.q || row.name.includes(dossier.q));
      const part = dossier.page === 1 ? hits.slice(0, 12) : hits.slice(12);
      if (dossier.view === 'libraryPage') return {
        enabled: true, admin: true, rows: part.map(({ id, name }) => ({ id, name, code: id,
          missing: 1, inventoryStatus: 'stored', stock: 0, pendingMeeting: true })),
        total: hits.length, page: dossier.page, pageSize: 12,
      };
      return { enabled: true, admin: true, rows: part, page: dossier.page, pageSize: 12,
        total: rows.length, labels: labels(dossier.view === 'library' ? rows : part) };
    },
  };
  require.cache[path] = { id: path, filename: path, loaded: true, exports: server } as unknown as NodeModule;
  runtime.wx = { pageScrollTo() {}, stopPullDownRefresh() {} };
  type Library = {
    data: { loading: boolean; filtered: typeof rows; libraryPages: number; keyword: string; profileCounts: { submitted: number } };
    showLogs(): Promise<void>;
    refresh(): Promise<void>;
    onHide(): void;
    onPullDownRefresh(): Promise<void>;
    onShow(): Promise<void>;
    turnLibrary(e: object): Promise<void>;
    applyFilters(): Promise<void>;
    setTab(tab: string): Promise<void>;
  };
  let page!: Library;
  runtime.Page = (definition: Library) => {
    page = Object.assign(definition, { setData(patch: object) { Object.assign(page.data, patch); } });
  };
  require('../apps/miniprogram/pages/samples/index.ts');
  await page.refresh();
  assert.equal(sessions, 1);
  const reads = ['libraryPage', 'master/categories/lookup'];
  assert.deepEqual(requests, reads);
  assert.equal(page.data.filtered[0]['stageLabel'], '待补充 1 项');
  assert.equal(page.data.filtered[0]['meetingLabel'], '待评审');
  assert.ok(!('receipts' in page.data.filtered[0]));
  assert.equal(page.data.filtered.length, 12);
  assert.equal(page.data.libraryPages, 2);
  await page.turnLibrary({ currentTarget: { dataset: { page: 2 } } });
  assert.deepEqual(requests, [...reads, 'libraryPage']);
  await page.showLogs();
  assert.equal(requests.at(-1), 'audit?pageSize=50');
  assert.equal(page.data.filtered[0].id, 's12');
  page.onHide();
  assert.equal(page.data.filtered.length, 0);
  await page.onShow();
  assert.equal(page.data.filtered[0].id, 's12');
  page.data.keyword = '样品5';
  requests.length = 0;
  await page.applyFilters();
  assert.deepEqual(requests, ['libraryPage']);
  assert.deepEqual(page.data.filtered.map(r => r.id), ['s5']);
  page.data.keyword = '样品3';
  const previous = page.applyFilters();
  page.data.keyword = '样品7';
  await page.applyFilters();
  slow.resolve();
  await previous;
  assert.deepEqual(page.data.filtered.map(row => row.id), ['s7']);
  page.data.keyword = '';
  await page.refresh();
  requests.length = 0;
  await page.setTab('profile');
  assert.deepEqual(requests, ['workbench.profile.get']);
  assert.equal(page.data.profileCounts.submitted, 13);
  assert.equal(page.data.libraryPages, 2);

  const slowCounts = Promise.withResolvers<{ mine: number; submitted: number }>();
  delayedCounts = slowCounts.promise;
  page.onHide();
  await page.onShow();
  assert.equal(page.data.loading, false);
  assert.equal(page.data.profileCounts.submitted, null);
  page.onHide();
  slowCounts.resolve({ mine: 99, submitted: 99 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.profileCounts.submitted, null);
  delayedCounts = undefined;
  await page.onShow();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(page.data.profileCounts.submitted, 13);
  assert.equal(profiles, 1);
  await page.onPullDownRefresh();
  assert.equal(profiles, 2);
  revision++;
  page.onHide();
  await page.onShow();
  assert.equal(profiles, 3);
  rotateOnLogin = true;
  page.onHide();
  await page.onShow();
  assert.equal(profiles, 4);
});
