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
