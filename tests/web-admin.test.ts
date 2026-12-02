const test = require('node:test');
const assert = require('node:assert/strict');
const { webFixture } = require('../scripts/demo/web-admin-fixture.ts');
const exp = require('../cloudfunctions/sencheWarehouse/export/index.ts');
const Excel = require('../tools/node_modules/exceljs');
const re2 = require('../tools/node_modules/re2js');
const { adminHttp, adminUrl } = require('../cloudfunctions/sencheWarehouse/admin/http.ts');
const adapter = { ...exp, run: (o: object) => exp.run({ ...o, excel: Excel, engine: re2.RE2JS }) };
async function setup() {
  const f = await webFixture(adapter);
  const http = adminHttp(adminUrl, f.web, __dirname);
  const call = async (
    action: string,
    args: unknown[] = [],
    cookie = '',
    revision?: number,
    origin = 'https://senche.space',
  ) => {
    const r = await http({
      path: '/mini',
      httpMethod: 'POST',
      headers: { origin, 'content-type': 'application/json', cookie },
      body: JSON.stringify({ action, args, revision }),
    });
    return { ...r, result: JSON.parse(r.body) };
  };
  const login = async (id?: string) => {
    const grant = await f.native('issueWebLogin', [], id);
    const exchange = await call('webLogin', [grant.data.token]);
    assert.equal(exchange.result.ok, true);
    assert.equal(exchange.result.data, undefined);
    assert.match(exchange.headers['Set-Cookie'], /HttpOnly.*SameSite=Strict.*Secure/);
    assert.equal((await call('webLogin', [grant.data.token])).statusCode, 401);
    return exchange.headers['Set-Cookie'].split(';')[0];
  };
  return { ...f, call, login };
}
test('failed administrator exchange keeps demo session, successful exchange unlocks privileged routes', async () => {
  const f = await setup();
  const demo = await f.call('webDemoLogin', [f.password]);
  const cookie = demo.headers['Set-Cookie'].split(';')[0];
  const failed = await f.call('webLogin', ['invalid'], cookie);
  assert.equal(failed.statusCode, 401);
  assert.equal(failed.headers['Set-Cookie'], undefined);
  assert.equal((await f.call('getSnapshot', [], cookie)).result.data.user.role, 'buyer');
  assert.equal((await f.call('listPhoneAllowlist', [], cookie)).statusCode, 403);
  const grant = await f.native('issueWebLogin');
  const exchange = await f.call('webLogin', [grant.data.token], cookie);
  assert.equal(exchange.statusCode, 200);
  const admin = exchange.headers['Set-Cookie'].split(';')[0];
  assert.equal((await f.call('listPhoneAllowlist', [], admin)).statusCode, 200);
  assert.equal((await f.call('previewSampleExport', [{scope:'all'}], admin)).statusCode, 200);
});
test('web login, whitelist and revocation share native WeChat membership', async () => {
  const f = await setup(),
    cookie = await f.login();
  const second = 'fixture-admin-openid-0000002';
  const w = async (action: string, args: unknown[] = []) => (await f.call(action, args, cookie)).result;
  assert.equal((await f.call('getSnapshot')).statusCode, 401);
  assert.equal(
    (await f.call('getSnapshot', [], cookie, undefined, 'https://outside.invalid')).statusCode,
    403,
  );
  assert.equal((await w('issueWebLogin')).ok, false);
  assert.equal((await w('createInvite')).ok, false);
  assert.equal((await f.native('listPhoneAllowlist')).ok, false);
  assert.equal((await f.call('listPhoneAllowlist', [], '')).statusCode, 401);
  assert.equal((await w('grantPhoneAccess', ['13800002000', '选品员', 'admin'])).ok, false);
  const member = await w('addUser', [{ name: '第二管理员', role: 'admin', openId: second }]);
  assert.equal(member.ok, true, member.message);
  assert.equal((await f.native('issueWebLogin', [], second)).ok, false);
  assert.equal((await f.native('loginPhone', ['second'], second)).code, 'PHONE_NOT_ALLOWED');
  const allowed = (await w('grantPhoneAccess', ['13800002000', '选品员'])).data;
  assert.equal(allowed.maskedPhone, '138****2000');
  assert.equal((await f.native('loginPhone', ['second'], second)).ok, true);
  const secondCookie = await f.login(second);
  assert.equal((await f.call('getSnapshot', [], secondCookie)).result.data.user.name, '第二管理员');
  assert.equal(
    (await f.call('previewSampleExport', [{ scope: 'all' }], secondCookie)).result.code,
    'EXPORT_ACCESS',
  );
  const entries = (await w('listPhoneAllowlist')).data;
  assert.equal(entries.length, 2);
  assert.ok(!JSON.stringify(entries).includes('13800002000'));
  assert.equal((await w('revokePhoneAccess', [allowed.id])).data.active, false);
  assert.equal((await f.call('getMembershipAdmin', [], secondCookie)).statusCode, 401);
  assert.equal((await f.native('getSnapshot', [], second)).code, 'PHONE_NOT_ALLOWED');
  await w('grantPhoneAccess', ['13800002000']);
  assert.equal((await f.native('getSnapshot', [], second)).code, 'PHONE_REQUIRED');
  assert.equal((await f.native('loginPhone', ['second'], second)).ok, true);
  assert.equal((await f.call('getMembershipAdmin', [], secondCookie)).statusCode, 401);
  const renewedCookie = await f.login(second);
  assert.equal((await f.call('getMembershipAdmin', [], renewedCookie)).result.ok, true);
  assert.equal((await w('setMemberActive', [member.data.id, false])).ok, true);
  assert.equal((await f.native('joinStatus', [], second)).data.status, 'disabled');
  assert.equal((await f.call('getSnapshot', [], secondCookie)).statusCode, 401);
  await w('setMemberActive', [member.data.id, true, 'buyer']);
  assert.equal((await f.native('issueWebLogin', [], second)).ok, false);
  assert.equal((await f.call('getSnapshot', [], secondCookie)).statusCode, 401);
  await w('grantPhoneAccess', ['13800003000', '采购']);
  const buyerId = 'fixture-buyer-openid-0000003';
  assert.equal((await f.native('loginPhone', ['buyer'], buyerId)).ok, true);
  assert.equal((await f.native('getSnapshot', [], buyerId)).data.user.role, 'buyer');
  assert.equal((await f.native('issueWebLogin', [], buyerId)).ok, false);
  await w('webLogout');
  assert.equal((await w('getSnapshot')).ok, false);
});
test('website saves once, edits against displayed revision and exports matching real XLSX', async () => {
  const f = await setup(),
    cookie = await f.login();
  const w = async (action: string, args: unknown[] = [], rev?: number) =>
    (await f.call(action, args, cookie, rev)).result;
  const initial = (await w('getSnapshot')).data,
    category = initial.categoryNodes.at(-1);
  const fields = {
    name: '验收杯',
    spec: '350ml',
    supplier: '合成厂',
    categoryId: category.id,
    category: category.path,
    quantity: 2,
    carrier: '测试快递',
    trackingNo: 'TEST-001',
    images: [],
  };
  const create = [fields, '', 'website-test-00000001', { intent: 'createNew', scope: initial.workspace }];
  const sample = await w('saveSample', create);
  assert.equal(sample.ok, true, sample.message);
  assert.equal((await w('saveSample', create)).data.id, sample.data.id);
  const detail = (await w('getSample', [sample.data.id])).data;
  const edit = [{ name: '验收杯新版' }, sample.data.id];
  assert.equal((await w('saveSample', edit, detail.revision)).ok, true);
  assert.equal((await w('saveSample', edit, detail.revision)).code, 'STALE');
  assert.equal((await f.native('getSample', [sample.data.id])).data.sample.name, '验收杯新版');
  const query = {
    scope: 'filtered',
    categoryId: category.id,
    mode: 'pattern',
    field: 'name',
    search: '杯|壶',
  };
  const p = await w('previewSampleExport', [query]);
  assert.equal(p.ok, true, p.message);
  assert.equal(p.data.total, 1);
  const x = await w('exportSamplesXlsx', [query, p.data.previewToken, 'export-web-000000000001']);
  assert.equal(x.ok, true, x.message);
  const workbook = new Excel.Workbook();
  await workbook.xlsx.load(Buffer.from(x.data.base64, 'base64'));
  assert.equal(workbook.worksheets[0].getCell('B2').value, '验收杯新版');
});

test('expired grants fail closed for both exchange and subsequent API calls', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const f = await setup();
  const grant = (await f.native('issueWebLogin')).data;
  now += 300001;
  assert.equal((await f.call('webLogin', [grant.token])).statusCode, 401);
  const cookie = await f.login();
  now += 3600001;
  assert.equal((await f.call('getSnapshot', [], cookie)).statusCode, 401);
  assert.equal((await f.call('createInvite', [], cookie)).statusCode, 401);
});

test('demo password opens separate buyer sessions, writes own samples, and cannot reach privileged operations', async () => {
  const f = await setup();
  assert.equal((await f.call('webDemoLogin', ['incorrect'])).statusCode, 401);
  const enter = async () => {
    const r = await f.call('webDemoLogin', [f.password]);
    assert.equal(r.statusCode, 200, r.body);
    assert.deepEqual(r.result, { ok: true });
    return r.headers['Set-Cookie'].split(';')[0];
  };
  const first = await enter(),
    second = await enter();
  const w = async (action: string, args: unknown[] = [], rev?: number) =>
    (await f.call(action, args, second, rev)).result;
  const s = (await w('getSnapshot')).data;
  assert.equal(s.user.name, '网页演示');
  assert.equal(s.user.role, 'buyer');
  assert.equal(s.users, undefined);
  assert.equal(s.memberDirectory, undefined);
  const roster = (await w('getSnapshot', [{ memberDirectory: true }])).data.memberDirectory;
  assert.deepEqual(roster, [{ name: '演示管理员', role: 'admin', active: true }]);
  const category = s.categoryNodes.at(-1);
  const fields = {
    name: '演示杯',
    supplier: '合成厂',
    spec: '500ml',
    categoryId: category.id,
    category: category.path,
    quantity: 1,
    carrier: '测试',
    trackingNo: 'FIXTURE',
    images: [],
  };
  const write = [fields, '', 'shared-web-test-0001', { intent: 'createNew', scope: s.workspace }];
  const result = await w('saveSample', write);
  assert.equal(result.ok, true, result.message);
  const detail = (await w('getSample', [result.data.id])).data;
  assert.equal(detail.sample.ownerId, s.user.id);
  assert.equal((await w('saveSample', [{ name: '更新杯' }, result.data.id], detail.revision)).ok, true);
  for (const action of [
    'listPhoneAllowlist',
    'grantPhoneAccess',
    'revokePhoneAccess',
    'getMembershipAdmin',
    'previewSampleExport',
    'exportSamplesXlsx',
    'deleteSample',
  ]) {
    assert.equal((await f.call(action, [], second)).statusCode, 403, action);
  }
  const adminCookie = await f.login();
  const admin = (await f.call('getSnapshot', [], adminCookie)).result.data;
  const other = (
    await f.call(
      'saveSample',
      [
        { ...fields, name: '管理员样品' },
        '',
        'admin-sample-test-0001',
        { intent: 'createNew', scope: admin.workspace },
      ],
      adminCookie,
    )
  ).result;
  assert.equal(other.ok, true, other.message);
  const latest = (await w('getSnapshot')).data;
  assert.equal((await w('saveSample', [{ name: '越权' }, other.data.id], latest.revision)).ok, false);
  await f.call('webLogout', [], first);
  assert.equal((await f.call('getSnapshot', [], first)).statusCode, 401);
  assert.equal((await w('getSnapshot')).ok, true);
  assert.equal((await f.call('setMemberActive', [s.user.id, false], adminCookie)).statusCode, 200);
  assert.equal((await f.call('setMemberActive', [s.user.id, true, 'buyer'], adminCookie)).statusCode, 200);
  assert.equal((await f.call('getSnapshot', [], second)).statusCode, 401);
  const afterRestore = await enter();
  await f.disableDemo();
  assert.equal((await f.call('getSnapshot', [], afterRestore)).statusCode, 401);
  assert.equal((await f.call('getSnapshot', [], adminCookie)).statusCode, 200);
});
test('web storage maintenance shares native state and rejects stale or demo writes', async () => {
  const f = await setup();
  const cookie = await f.login();
  const demo = await f.call('webDemoLogin', [f.password]);
  const demoCookie = demo.headers['Set-Cookie'].split(';')[0];
  for (const [action, field] of [['maintainShelf', 'shelves'], ['maintainCategory', 'categoryNodes']]) {
    const command = [{ operation: 'add', parentId: '', name: '网页测试' }];
    const { revision } = (await f.call('getSnapshot', [], cookie)).result.data;
    assert.equal((await f.call(action, command, demoCookie, revision)).statusCode, 403);
    const write = await f.call(action, command, cookie, revision);
    assert.equal(write.result.ok, true, write.result.message);
    assert.equal((await f.call(action, command, cookie, revision)).statusCode, 409);
    assert.ok((await f.native('getSnapshot')).data[field].some((row: {name: string}) => row.name === '网页测试'));
  }
});
