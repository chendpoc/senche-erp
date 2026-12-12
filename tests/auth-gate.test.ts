const { test } = require('node:test');
const assert = require('node:assert/strict');

test('auth gate preserves the specific unavailable reason', t => {
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const pagePath = require.resolve('../apps/miniprogram/pages/auth-gate/index.ts');
  const original = new Map([apiPath, pagePath].map(path => [path, require.cache[path]]));
  require.cache[apiPath] = { exports: { authReason: () => 'UNAVAILABLE' } };
  delete require.cache[pagePath];
  let definition;
  globalThis.Page = value => { definition = value; };
  t.after(() => {
    delete globalThis.Page;
    for (const [path, module] of original) {
      if (module) require.cache[path] = module;
      else delete require.cache[path];
    }
  });
  require(pagePath);
  const page = { data: {}, setData(update) { Object.assign(this.data, update); } };
  definition.showReason.call(page, 'UNAVAILABLE', '无法连接统一服务，请检查网络后重试');
  assert.equal(page.data.message, '无法连接统一服务，请检查网络后重试');
});

test('mini launch waits for admission, attaches the issued token and redirects when a session is revoked', async t => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  const original = new Map([configPath, apiPath, serverPath].map(path => [path, require.cache[path]]));
  require.cache[configPath] = { exports: {
    appId: 'wx0d1335302a36aa18', envId: 'combined-pony-d8g6eu28363d20b29',
    apiOrigin: 'http://127.0.0.1:9000', workspaceId: '65bfcd63b4754c74', mode: 'production',
  } };
  for (const path of [apiPath, serverPath]) delete require.cache[path];
  const calls = [], routes = [], exits = [];
  let revoked = false;
  const session = {
    access_token: 'proof', refresh_token: 'refresh', expires_in: 900,
    user: { id: 'u', name: 'User' }, permissions: ['sample:list:view'], menus: [], roleIds: ['internal_buyer'],
  };
  Object.assign(globalThis, {
    getCurrentPages: () => [{ route: 'pages/samples/index' }],
    wx: {
      reLaunch: ({ url }) => routes.push(url),
      exitMiniProgram: () => exits.push('exit'),
      cloud: { callFunction: async () => ({ result: { assertion: 'signed' } }) },
      request: async ({ url, data, header }) => {
        calls.push({ url, data, header });
        if (url.endsWith('/auth/wechat') || url.endsWith('/auth/refresh')) {
          if (revoked) return { statusCode: 401, data: JSON.stringify({ ok: false, code: 'ACCOUNT_DISABLED', message: 'disabled' }) };
          return { statusCode: 200, data: JSON.stringify({ ok: true, data: session }) };
        }
        if (revoked) return { statusCode: 401, data: JSON.stringify({ ok: false, code: 'ACCOUNT_DISABLED', message: 'disabled' }) };
        if (url.endsWith('/samples?pageSize=200')) return { statusCode: 200, data: JSON.stringify({ ok: true, data: { rows: [] } }) };
        if (url.endsWith('/master/categories/lookup') || url.endsWith('/master/suppliers/lookup') || url.endsWith('/master/shelves/lookup'))
          return { statusCode: 200, data: JSON.stringify({ ok: true, data: { rows: [] } }) };
        throw new Error('unexpected ' + url);
      },
    },
  });
  t.after(() => {
    delete globalThis.wx;
    delete globalThis.getCurrentPages;
    for (const path of [apiPath, serverPath]) delete require.cache[path];
    for (const [path, module] of original) {
      if (module) require.cache[path] = module;
      else delete require.cache[path];
    }
  });
  const api = require(apiPath);
  await Promise.all([api.startSession(), api.getSnapshot()]);
  assert.equal(calls.filter(call => call.url.endsWith('/auth/wechat')).length, 1);
  assert.equal(calls.find(call => call.url.endsWith('/samples?pageSize=200')).header.Authorization, 'Bearer proof');
  assert.equal(api.hasPerm('sample:list:view'), true);
  revoked = true;
  await assert.rejects(api.getSnapshot(), { code: 'ACCOUNT_DISABLED' });
  assert.equal(api.hasPerm('sample:list:view'), false);
  assert.equal(api.authReason(), 'ACCOUNT_DISABLED');
  assert.deepEqual(exits, ['exit']);
  assert.deepEqual(routes, []);
  const gateReasons = [];
  globalThis.getCurrentPages = () => [{ route: 'pages/auth-gate/index', showReason: code => gateReasons.push(code) }];
  api.clearSession('PHONE_REQUIRED');
  assert.deepEqual(gateReasons, ['PHONE_REQUIRED']);
  assert.deepEqual(routes, []);
});

test('non-whitelisted accounts exit the mini program instead of showing a retry gate', () => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  const original = new Map([configPath, serverPath].map(path => [path, require.cache[path]]));
  require.cache[configPath] = { exports: {
    appId: 'wx0d1335302a36aa18', envId: 'combined-pony-d8g6eu28363d20b29', mode: 'production', transport: 'cloud',
  } } as NodeModule;
  delete require.cache[serverPath];
  const exits: string[] = [];
  const routes: string[] = [];
  Object.assign(globalThis, {
    getCurrentPages: () => [],
    wx: {
      exitMiniProgram: () => exits.push('exit'),
      reLaunch: ({ url }: { url: string }) => routes.push(url),
    },
  });
  const server = require(serverPath);
  try {
    for (const code of ['ALLOWLIST_NOT_FOUND', 'ALLOWLIST_EXPIRED', 'ACCOUNT_DISABLED']) {
      server.clearSession(code);
    }
    assert.deepEqual(exits, ['exit', 'exit', 'exit']);
    assert.deepEqual(routes, []);
    server.clearSession('UNAVAILABLE');
    assert.deepEqual(routes, ['/pages/auth-gate/index']);
  } finally {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const [path, module] of original) {
      if (module) require.cache[path] = module;
      else delete require.cache[path];
    }
  }
});
