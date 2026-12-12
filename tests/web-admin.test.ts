const test = require('node:test');
const assert = require('node:assert/strict');
const { webFixture } = require('../scripts/demo/web-admin-fixture.cts');
const exp = require('../cloudfunctions/sencheWarehouse/export/index.ts');
const Excel = require('../tools/node_modules/exceljs');
const re2 = require('../tools/node_modules/re2js');
const { adminHttp, adminUrl } = require('../cloudfunctions/sencheWarehouse/admin/http.ts');
const adapter = { ...exp, run: (o: object) => exp.run({ ...o, excel: Excel, engine: re2.RE2JS }) };
async function setup() {
  const f = await webFixture(adapter);
  const http = adminHttp(adminUrl, f.web);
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
    assert.match(exchange.headers['Set-Cookie'], /HttpOnly; SameSite=Strict; Max-Age=3600; Secure/);
    assert.equal((await call('webLogin', [grant.data.token])).statusCode, 401);
    return exchange.headers['Set-Cookie'].split(';')[0];
  };
  return { ...f, call, login };
}
test('shared passwords and retired buyer sessions grant no warehouse access', async () => {
  const f = await setup();
  const retired = f.seedRetiredSession();
  const password = await f.call('webDemoLogin', ['previously-configured-password']);
  assert.equal(password.statusCode, 401);
  assert.doesNotMatch(password.headers['Set-Cookie'] || '', /senche_admin=[a-f0-9]{64}/);
  for (const action of ['getSnapshot', 'saveSample', 'previewSampleExport', 'getMembershipAdmin']) {
    assert.equal((await f.call(action, [], retired)).statusCode, 401, action);
  }
  const admin = await f.login();
  assert.equal((await f.call('listPhoneAllowlist', [], admin)).statusCode, 200);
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
  const internal = await w('grantPhoneAccess', ['13800003000', '采购', 'internalBuyer']);
  assert.equal(internal.data.role, 'internalBuyer');
  const buyerId = 'fixture-buyer-openid-0000003';
  assert.equal((await f.native('loginPhone', ['buyer'], buyerId)).ok, true);
  assert.equal((await f.native('getSnapshot', [], buyerId)).data.user.role, 'internalBuyer');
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

test('web storage maintenance shares native state and rejects stale or demo writes', async () => {
  const f = await setup();
  const cookie = await f.login();
  const demoCookie = f.seedRetiredSession();
  for (const [action, field] of [['maintainShelf', 'shelves'], ['maintainCategory', 'categoryNodes']]) {
    const command = [{ operation: 'add', parentId: '', name: '网页测试' }];
    const { revision } = (await f.call('getSnapshot', [], cookie)).result.data;
    assert.equal((await f.call(action, command, demoCookie, revision)).statusCode, 401);
    const write = await f.call(action, command, cookie, revision);
    assert.equal(write.result.ok, true, write.result.message);
    assert.equal((await f.call(action, command, cookie, revision)).statusCode, 409);
    assert.ok((await f.native('getSnapshot')).data[field].some((row: {name: string}) => row.name === '网页测试'));
  }
});

test('web login code cookie follows the code lifetime', async () => {
  const http = adminHttp(adminUrl, async () => ({
    ok: true, data: { token: 'a'.repeat(64), expires_in: 45 },
  }));
  const response = await http({
    path: '/mini', httpMethod: 'POST',
    headers: { origin: 'https://senche.space', 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'webLogin', args: ['a'.repeat(64)] }),
  });
  assert.match(response.headers['Set-Cookie'], /Max-Age=45;/);
});

test('auth transport stores and rotates the web token pair in a cookie, excludes it from JSON and preserves 401/403', async () => {
  const access='ab'.repeat(32), refresh='cd'.repeat(32);
  const credentials: {credential:string;refreshCredential?:string;rateKey?:string}[]=[];
  const http=adminHttp(adminUrl,async (cmd:{action:string},web:{credential:string;refreshCredential?:string;rateKey?:string})=>{
    credentials.push(web);
    if (cmd.action==='denied') return {ok:false,status:403,code:'FORBIDDEN'};
    if (cmd.action==='expired') return {ok:false,status:401,code:'UNAUTHORIZED'};
    return {ok:true,data:{access_token:access,refresh_token:refresh,expires_in:1234,refresh_expires_in:5678,user:{id:'test'},permissions:[],menus:[]}};
  }, __dirname);
  const call=(action:string,cookie='',args:unknown[]=[])=>http({
    path:'/mini',httpMethod:'POST',headers:{origin:'https://senche.space','content-type':'application/json',cookie,'x-forwarded-for':'spoofed'},
    requestContext:{identity:{sourceIp:'trusted-source'}}, body:JSON.stringify({action,args}),
  });
  const login=await call('auth.passwordLogin');
  assert.equal(login.statusCode,200);
  assert.doesNotMatch(login.body,/access_token|refresh_token|abababab|cdcdcdcd/);
  assert.match(login.headers['Set-Cookie'],/HttpOnly; SameSite=Strict; Max-Age=5678; Secure/);
  const cookie=login.headers['Set-Cookie'].split(';')[0];
  await call('auth.refresh',cookie);
  assert.equal(credentials.at(-1)?.refreshCredential,refresh);
  assert.equal(credentials.at(-1)?.credential,access);
  assert.equal(credentials.at(-1)?.rateKey,'trusted-source');
  assert.equal((await call('denied',cookie)).statusCode,403);
  assert.equal((await call('expired',cookie)).statusCode,401);
  assert.equal((await call('denied',cookie,['a'.repeat(70000)])).statusCode,413);
  assert.equal((await call('allowlist.batchImport',cookie,['a'.repeat(70000)])).statusCode,200);
  assert.equal((await call('allowlist.batchImport',cookie,['a'.repeat(1600000)])).statusCode,413);
});
