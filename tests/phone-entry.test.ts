const test = require('node:test');
const assert = require('node:assert/strict');
const runtime = globalThis as unknown as Record<string, unknown>;

function fixture(t, role = 'buyer') {
  const config = require('../apps/miniprogram/config/cloudbase');
  t.mock.method(require('../apps/miniprogram/services/cloudbase'), 'initialize', () => ({ state: 'initialized' }));
  const routes = [];
  const opened = [];
  const calls = [];
  let activePage;
  let state = 'PHONE_REQUIRED';
  let memberId = role;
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
        if (action === 'resolveCode') return { result: { ok: true, data: { kind: 'sample', sampleId: 'batch-2' } } };
        return { result: { ok: true, data: { user: { id: memberId, role }, categories: [], shelves: [],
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
  const homePath = require.resolve('../apps/miniprogram/pages/samples/index.ts');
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
  return { home, routes, opened, calls, api: require('../apps/miniprogram/services/warehouse-api'),
    setPage(page) { activePage = page; }, setMember(id) { memberId = id; }, setState(value) { state = value; }, setBinding(next) { binding = next; } };
}

for (const role of ['buyer', 'admin']) test(role + ' direct sample entry retains the target through refusal and rechecks access before resuming', async t => {
  const f = fixture(t, role);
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
  assert.equal(f.home.data.user.role, role);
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


for (const entry of ['home', 'query']) test(entry + ' sample-label lookup interrupted by login resumes once for the original member', async t => {
  const f = fixture(t);
  f.setState('active');
  await f.home.onShow();
  const code = 'SENCHE:SQ1:' + 'a'.repeat(32);
  const attempt = { memberId: 'buyer', id: 'scan-phone-entry-001' };
  f.setState('PHONE_REQUIRED');
  if (entry === 'home') {
    await f.home.resolveInput(code, f.home.beginLookup(), attempt);
  } else {
    let definition;
    runtime.Page = page => { definition = page; };
    const path = require.resolve('../apps/miniprogram/pages/sample-query/index');
    delete require.cache[path];
    require(path);
    t.after(() => { delete require.cache[path]; });
    const page = { ...definition, data: structuredClone(definition.data), route: 'pages/sample-query/index', setData: f.home.setData };
    f.setPage(page);
    page.onLoad();
    page._scope = { user: { id: 'buyer' } };
    await page.resolveAndOpen(code, attempt);
    assert.equal(page._scope, null);
    assert.equal(page.data.state, 'access');
    const route = new URL(f.routes[0], 'https://test.invalid');
    f.setPage(f.home);
    f.home.onLoad(Object.fromEntries(route.searchParams));
    await f.home.onShow();
  }
  assert.deepEqual(f.opened, []);
  await f.home.authorizePhone({ detail: { code: 'allowed-code' } });
  await f.home.onShow();
  assert.deepEqual(f.opened, ['/pages/sample-detail/index?id=batch-2']);
  assert.deepEqual(f.calls.filter(c => c.action === 'recordCameraScan').map(c => c.args),
    [['sample', 'batch-2', 'buyer', attempt.id]]);
});

test('a denied attachment clears the displayed detail even if WeChat fails to navigate', async t => {
  const f = fixture(t);
  let definition;
  runtime.Page = page => { definition = page; };
  const path = require.resolve('../apps/miniprogram/pages/sample-detail/index');
  delete require.cache[path];
  require(path);
  t.after(() => { delete require.cache[path]; });
  const page = { ...definition, route: 'pages/sample-detail/index', options: { id: 'batch' },
    data: { ...definition.data, sample: { id: 'batch' }, logs: [{}], qrPayload: 'old', retryWrite: true }, setData: f.home.setData };
  f.setPage(page);
  globalThis.wx.reLaunch = ({ fail }) => fail();
  f.setState('MEMBERSHIP');
  await assert.rejects(f.api.getSampleSheet('batch'), { code: 'MEMBERSHIP' });
  assert.equal(page.data.sample, null);
  assert.deepEqual(page.data.logs, []);
  assert.equal(page.data.qrPayload, '');
  assert.equal(page.data.retryWrite, false);
  assert.equal(page.admissionRedirecting, false);
});


test('a camera result waiting for foreground authorization never follows a different member into the warehouse', async t => {
  const f = fixture(t);
  f.setState('active');
  await f.home.onShow();
  const attempt = { memberId: 'buyer', id: 'scan-before-foreground' };
  f.home.pendingCamera = { lookup: f.home.beginLookup(), attempt, result: 'SENCHE:SQ1:' + 'b'.repeat(32) };
  f.setState('PHONE_REQUIRED');
  await f.home.onShow();
  assert.equal(f.home.returnScan.attempt, attempt);
  f.setMember('different-buyer');
  await f.home.authorizePhone({ detail: { code: 'allowed-code' } });
  assert.deepEqual(f.opened, []);
  assert.equal(f.home.returnScan, null);
  assert.equal(f.calls.some(c => c.action === 'resolveCode' || c.action === 'recordCameraScan'), false);
});
