const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

function page(mode, api, destinations: string[] = []) {
  let definition;
  const wx = { setNavigationBarTitle() {}, reLaunch({ url }) { destinations.push(url); } };
  const entry = require.resolve('../apps/miniprogram/pages/membership/index.ts');
  const pageRequire = require('node:module').createRequire(entry);
  const source = readFileSync(entry, 'utf8');
  runInNewContext(source, {
    wx, Page: value => { definition = value; },
    require: path => path.endsWith('warehouse-api') ? api
      : path.endsWith('page-utils') ? { toast() {}, confirm: async () => true } : pageRequire(path),
  });
  const instance = { ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch); } };
  instance.onLoad({ mode });
  return instance;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

const roster = () => ({ currentId: 'manager', invites: [], applications: [], users: [], duties: [] });

test('legacy admission links reopen the phone login screen without submitting an invitation', async () => {
  const destinations = [];
  const p = page(undefined, {}, destinations);
  await p.onShow();
  assert.deepEqual(destinations, ['/pages/samples/index']);
  assert.equal(p.data.people, null);
});

test('a hidden management page drops the roster; late reads cannot restore it after access denial', async () => {
  const delayed = deferred();
  const api = { getMembershipAdmin: async () => roster() };
  const p = page('admin', api);
  await p.onShow();
  assert.ok(p.data.people);
  p.onHide();
  assert.equal(p.data.people, null);
  api.getMembershipAdmin = () => delayed.promise;
  const oldRead = p.onShow();
  p.onHide();
  api.getMembershipAdmin = async () => { throw Object.assign(Error('仅管理员可操作'), { code: 'REJECTED' }); };
  await p.onShow();
  delayed.resolve(roster());
  await oldRead;
  assert.equal(p.data.people, null);
  assert.match(p.data.error, /仅管理员/);
});

test('finishing an existing membership review after dismissal cannot refresh the old roster', async () => {
  const delayed = deferred();
  let reads = 0;
  const p = page('admin', { getMembershipAdmin: async () => { reads++; return roster(); }, reviewMembership: () => delayed.promise });
  await p.onShow();
  const request = p.approve({ currentTarget: { dataset: { id: 'pending', name: '测试成员' } } });
  await new Promise(resolve => setImmediate(resolve));
  p.onHide();
  delayed.resolve({ success: true });
  await request;
  assert.equal(p.data.people, null);
  assert.equal(reads, 1);
});
