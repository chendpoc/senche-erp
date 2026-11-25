const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

function page(mode, api) {
  let definition;
  const wx = { setNavigationBarTitle() {}, reLaunch() { throw Error('unexpected warehouse relaunch'); } };
  const source = readFileSync(require.resolve('../pages/membership/index.ts'), 'utf8');
  runInNewContext(source, {
    wx, Page: value => { definition = value; },
    require: path => path.endsWith('warehouse-api') ? api : { toast() {} },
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

test('the admission route still reads the verified status of an active member and allows unregistered applications', async () => {
  const active = page(undefined, { joinStatus: async () => ({ status: 'active', phoneVerified: true }) });
  await active.onShow();
  assert.equal(active.data.status, 'active');
  assert.equal(active.data.phoneVerified, true);
  const join = page(undefined, { joinStatus: async () => ({ status: 'unregistered' }) });
  await join.onShow();
  assert.equal(join.data.status, 'unregistered');
});

test('a hidden management page drops the roster and invite; late reads cannot restore them after access denial', async () => {
  const delayed = deferred();
  const api = { getMembershipAdmin: async () => roster(), createInvite: async () => ({ token: 'demo-only' }) };
  const p = page('admin', api);
  await p.onShow();
  await p.createInvite();
  assert.ok(p.data.people);
  assert.ok(p.data.newInvite);
  p.onHide();
  assert.equal(p.data.people, null);
  assert.equal(p.data.newInvite, null);
  api.getMembershipAdmin = () => delayed.promise;
  const oldRead = p.onShow();
  p.onHide();
  api.getMembershipAdmin = async () => { throw Object.assign(Error('仅管理员可操作'), { code: 'REJECTED' }); };
  await p.onShow();
  delayed.resolve(roster());
  await oldRead;
  assert.equal(p.data.people, null);
  assert.equal(p.data.newInvite, null);
  assert.match(p.data.error, /仅管理员/);
});

test('an invite reply after dismissal is never displayed or refreshed with the old authorization', async () => {
  const delayed = deferred();
  let reads = 0;
  const p = page('admin', { getMembershipAdmin: async () => { reads++; return roster(); }, createInvite: () => delayed.promise });
  await p.onShow();
  const request = p.createInvite();
  await Promise.resolve();
  p.onHide();
  delayed.resolve({ token: 'hidden' });
  await request;
  assert.equal(p.data.newInvite, null);
  assert.equal(p.data.people, null);
  assert.equal(reads, 1);
});
