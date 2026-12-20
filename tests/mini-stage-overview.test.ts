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
