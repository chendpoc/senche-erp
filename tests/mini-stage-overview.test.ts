const test = require('node:test');
const assert = require('node:assert/strict');
const api = require('../apps/miniprogram/services/warehouse-api.js');
let component;
global.Component = (options) => {
  component = options;
};
require('../apps/miniprogram/components/stage-overview/index.ts');
delete global.Component;

function setup(t) {
  const requests = [],
    routes = [];
  let owner = 'workspace/admin';
  global.wx = { navigateTo: ({ url }) => routes.push(url) };
  t.after(() => {
    delete global.wx;
  });
  t.mock.method(api, 'draftOwner', () => owner);
  t.mock.method(api, 'flowRequest', (action, input) => {
    assert.equal(action, 'workflow.currentNode');
    const pending = Promise.withResolvers();
    requests.push({ input, ...pending });
    return pending.promise;
  });
  const page = {
    ...component.methods,
    data: { ...component.data, sampleId: 'A' },
    setData(data) {
      Object.assign(this.data, data);
    },
  };
  return {
    page,
    requests,
    routes,
    switchAccount: () => {
      owner = 'workspace/buyer';
    },
  };
}

const tap = (node) => ({ currentTarget: { dataset: { node } } });
function response(id, key, version = 1) {
  return {
    overview: {
      id,
      instanceId: 'case-' + id,
      expectedVersion: version,
      summary: '样品' + id,
      selectedStageId: key,
      historyPage: 1,
      definitionVersionId: 'flow-4',
      definitionNumber: 4,
      nextStep: '下一步 总办确认',
      blind: false,
      archived: false,
      infos: ['start', 'active'].map((k) => ({
        id: k,
        title: k,
        status: k === 'active' ? 'active' : 'completed',
        next: [],
        display: true,
        hasDetails: true,
        actionable: k === 'active',
        missing: [],
        formRef: k === key ? 'main' : undefined,
        extraFormRefs: [],
      })),
      forms: key ? { main: { title: id + '-' + key, fields: [], history: [] } } : {},
    },
  };
}

test('mini overview discards a stale sample, stage and version, then reopens only the assigned task', async (t) => {
  const { page, requests, routes } = setup(t);
  const a = page.load();
  page.data.sampleId = 'B';
  const b = page.load();
  requests[1].resolve(response('B'));
  await b;
  requests[0].resolve(response('A'));
  await a;
  assert.equal(page.data.summary, '样品B');
  const old = page.toggle(tap('start')),
    latest = page.toggle(tap('active'));
  requests[3].resolve(response('B', 'active'));
  await latest;
  requests[2].resolve(response('B', 'start'));
  await old;
  assert.equal(page.data.forms[0].title, 'B-active');
  page.handle(tap('start'));
  assert.equal(routes.length, 0);
  page.handle(tap('active'));
  assert.deepEqual(routes, ['/pages/sample-form/index?id=B&nodeKey=active']);
  const changed = page.toggle(tap('start'));
  requests[4].resolve(response('B', 'start', 2));
  await changed;
  assert.deepEqual(page.data.forms, []);
  assert.match(page.data.problem, /刷新/);
});

test('mini overview clears sensitive fields after account changes and ignores detached requests', async (t) => {
  const { page, requests, switchAccount, routes } = setup(t);
  const load = page.load();
  requests[0].resolve(response('A'));
  await load;
  const late = page.toggle(tap('start'));
  switchAccount();
  requests[1].resolve(response('A', 'start'));
  await late;
  assert.deepEqual(page.data.forms, []);
  assert.deepEqual(page.data.sections, []);
  assert.equal(page.data.summary, '');
  assert.match(page.data.error, /刷新/);
  page.handle(tap('active'));
  assert.equal(routes.length, 0);
  const next = page.load();
  component.lifetimes.detached.call(page);
  page.setData = () => assert.fail('detached component updated');
  requests[2].resolve(response('A'));
  await next;
  assert.equal(page.overview, null);
});

test('mini history paging keeps the selected stage, verifies the page and binds file reads to it', async (t) => {
  const { page, requests } = setup(t);
  let pending = page.load();
  requests[0].resolve(response('A'));
  await pending;
  assert.equal(page.data.nextStep, '下一步 总办确认');
  assert.equal(page.data.definitionNumber, 4);
  pending = page.toggle(tap('start'));
  const first = response('A', 'start');
  first.overview.hasMoreHistory = true;
  requests[1].resolve(first);
  await pending;
  assert.equal(page.data.hasMoreHistory, true);
  const next = { currentTarget: { dataset: { node: 'start', page: 2 } } };
  pending = page.toggle(next);
  assert.equal(page.data.forms.length, 0);
  assert.equal(requests[2].input.historyPage, 2);
  const second = response('A', 'start');
  second.overview.historyPage = 2;
  second.overview.forms.main.fields = [{ id: 'x', value: 'draft' }];
  requests[2].resolve(second);
  await pending;
  assert.equal(page.data.historyPage, 2);
  assert.equal(page.data.hasMoreHistory, false);
  assert.equal(page.data.forms[0].expanded, true);
  pending = page.openFile({ currentTarget: { dataset: { file: 'att' } } });
  assert.equal(requests[3].input.historyPage, 2);
  assert.equal(requests[3].input.stageKey, 'start');
  await page.toggle(tap('start'));
  requests[3].resolve({ object_key: 'att' });
  await pending;
  assert.equal(page.data.opened, '');
  assert.equal(page.data.historyPage, 1);
  pending = page.toggle(next);
  requests[4].resolve(first);
  await pending;
  assert.match(page.data.problem, /刷新/);
  assert.equal(page.data.forms.length, 0);
});

test('分组详情复用首页投影，自动读取对应资料且排期字段不混入核价', async (t) => {
  const {page, requests} = setup(t);
  const summary = response('A');
  summary.overview.infos[0].id = 'N6B_PRICING_BOM';
  page.data.categoryKey = 'pricing';
  page.data.stageKey = 'N6B_PRICING_BOM';
  page.data.providedView = summary;
  const load = page.load();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].input.stageKey, 'N6B_PRICING_BOM');
  const selected = response('A','N6B_PRICING_BOM');
  selected.overview.infos[0] = {...summary.overview.infos[0], formRef:'main'};
  selected.overview.forms.main.fields = [
    {id:'pricing_guidance_price',label:'指导价',value:'37.85'},
    {id:'production_days',label:'生产天数',value:'5'},
  ];
  requests[0].resolve(selected);
  await load;
  assert.deepEqual(page.data.forms[0].fields.map(f=>f.id), ['pricing_guidance_price']);
});
