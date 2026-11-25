const test = require('node:test');
const assert = require('node:assert/strict');
const runtime = globalThis as unknown as Record<string, unknown>;

function fixture(t) {
  const config = require('../config/cloudbase');
  t.mock.method(require('../services/cloudbase'), 'initialize', () => ({ state: 'initialized' }));
  const routes = [];
  const opened = [];
  const calls = [];
  let activePage;
  let state = 'PHONE_REQUIRED';
  let binding = async code => {
    if (code !== 'allowed-code') return { ok: false, code: 'PHONE_NOT_ALLOWED', message: '请联系管理员核对名单' };
    state = 'active';
    return { ok: true, data: { phoneVerified: true } };
  };
  runtime.wx = {
    cloud: {
      callFunction: async ({ data: { action, args } }) => {
        calls.push({ action, args });
        if (action === 'loginPhone') return { result: await binding(args[0]) };
        if (action === 'checkRelease') return { result: { ok: true, data: { ...config } } };
        if (state !== 'active') return { result: { ok: false, code: state, message: '访问待核对' } };
        return { result: { ok: true, data: { user: { id: 'buyer', role: 'buyer' }, categories: [], shelves: [],
          samples: [{ id: 'sample-1', name: '测试样品', category: [] }] } } };
      },
    },
    navigateTo: ({ url }) => opened.push(url),
    reLaunch: ({ url }) => routes.push(url),
    showToast() {},
  };
  runtime.getCurrentPages = () => [activePage];
  let definition;
  runtime.Page = value => { definition = value; };
  const homePath = require.resolve('../pages/samples/index.ts');
  delete require.cache[homePath];
  require(homePath);
  const home = { ...definition, route: 'pages/samples/index', data: structuredClone(definition.data),
    setData(patch) { Object.assign(this.data, patch); } };
  activePage = home;
  t.after(() => {
    delete runtime.wx;
    delete runtime.Page;
    delete runtime.getCurrentPages;
    delete require.cache[homePath];
  });
  return { home, routes, opened, calls, api: require('../services/warehouse-api'),
    setPage(page) { activePage = page; }, setState(value) { state = value; }, setBinding(next) { binding = next; } };
}

test('direct sample entry requires a WeChat phone code, retains the target through refusal, and rechecks access before resuming', async t => {
  const f = fixture(t);
  const id = 'sample/1?x=y';
  const unitId = 'unit&1';
  const query = 'id=sample%2F1%3Fx%3Dy&unitId=unit%261';
  f.setPage({ route: 'pages/sample-detail/index', options: { id, unitId, next: 'https://example.invalid' } });
  await assert.rejects(f.api.getSample(id), { code: 'PHONE_REQUIRED' });
  assert.deepEqual(f.routes, ['/pages/samples/index?' + query]);

  f.setPage(f.home);
  f.home.onLoad({ id, unitId });
  await f.home.onShow();
  assert.equal(f.home.data.canAuthorizePhone, true);
  assert.deepEqual(f.home.data.samples, []);
  await f.home.authorizePhone({ detail: { errMsg: 'getPhoneNumber:fail user deny' } });
  assert.match(f.home.data.error, /取消/);
  assert.equal(f.calls.filter(c => c.action === 'loginPhone').length, 0);
  await f.home.authorizePhone({ detail: { code: 'unlisted-code' } });
  assert.match(f.home.data.error, /管理员/);
  assert.equal(f.home.data.canAuthorizePhone, true);
  assert.deepEqual(f.opened, []);

  await f.home.authorizePhone({ detail: { code: 'allowed-code', phoneNumber: 'client-value-ignored' } });
  assert.deepEqual(f.calls.slice(-2), [{ action: 'loginPhone', args: ['allowed-code'] }, { action: 'getSnapshot', args: [{ thumbnails: true }] }]);
  assert.equal(f.home.data.user.id, 'buyer');
  assert.deepEqual(f.opened, ['/pages/sample-detail/index?' + query]);
  await f.home.onShow();
  assert.equal(f.opened.length, 1);
  f.setState('PHONE_NOT_ALLOWED');
  f.home.onHide();
  await f.home.onShow();
  assert.deepEqual(f.home.data.user, {});
  assert.deepEqual(f.home.data.samples, []);
  assert.equal(f.home.data.accessDenied, true);
  assert.equal(f.home.data.canAuthorizePhone, false);
});

test('a pending code cannot be exchanged twice and a login acknowledgement alone cannot open samples', async t => {
  const f = fixture(t);
  f.home.onLoad({});
  await f.home.onShow();
  let settle;
  f.setBinding(() => new Promise(resolve => { settle = resolve; }));
  const one = f.home.authorizePhone({ detail: { code: 'one-time' } });
  await f.home.authorizePhone({ detail: { code: 'one-time' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.filter(c => c.action === 'loginPhone').length, 1);
  f.setState('MEMBERSHIP');
  settle({ ok: true, data: { phoneVerified: true } });
  await one;
  assert.deepEqual(f.home.data.user, {});
  assert.deepEqual(f.opened, []);
  assert.equal(f.home.data.canAuthorizePhone, false);
  assert.equal(f.home.data.authorizingPhone, false);
  await f.home.authorizePhone({ detail: { code: 'repeat' } });
  assert.equal(f.calls.filter(c => c.action === 'loginPhone').length, 1);
});

test('a protected action clears an open home screen; denying other entry routes forwards no untrusted destination', async t => {
  const f = fixture(t);
  f.setState('active');
  await f.home.onShow();
  assert.equal(f.home.data.samples.length, 1);
  f.setState('PHONE_NOT_ALLOWED');
  f.home.openScan();
  await assert.rejects(f.api.resolveCode('example'), { code: 'PHONE_NOT_ALLOWED' });
  assert.equal(f.home.data.scanVisible, false);
  assert.deepEqual(f.home.data.filtered, []);
  assert.deepEqual(f.home.data.user, {});
  f.setPage({ route: 'pages/membership/index', options: { mode: 'admin', id: 'untrusted', next: '/pages/shelves/index' } });
  await assert.rejects(f.api.getMembershipAdmin(), { code: 'PHONE_NOT_ALLOWED' });
  assert.deepEqual(f.routes, ['/pages/samples/index']);
});

test('native failures before consent show a specific next action and never send unverified data', async t => {
  const f = fixture(t);
  await f.home.onShow();
  for (const [detail, expected] of [
    [{ errno: 1400001 }, /验证额度.*1400001/],
    [{ errMsg: 'getPhoneNumber:fail api scope is not declared in the privacy agreement' }, /隐私保护指引/],
    [{ errMsg: 'getPhoneNumber:fail no permission' }, /认证状态/],
    [{ errMsg: 'getPhoneNumber:fail network timeout' }, /网络/],
    [{ errno: -999, errMsg: 'private-details' }, /微信错误码 -999/],
    [{ encryptedData: 'private-details', iv: 'secret' }, /更新微信/],
    [{ code: ' ' }, /微信未提供错误码/],
  ] as const) {
    await f.home.authorizePhone({ detail });
    assert.match(f.home.data.error, expected);
    assert.doesNotMatch(f.home.data.error, /private-details|secret/);
    assert.equal(f.home.data.canAuthorizePhone, true);
  }
  assert.equal(f.calls.filter(c => c.action === 'loginPhone').length, 0);
});
