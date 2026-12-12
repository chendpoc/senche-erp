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
  definition.showReason.call(page, 'UNAVAILABLE', '无法连接云仓库，请检查网络后重试');
  assert.equal(page.data.message, '无法连接云仓库，请检查网络后重试');
});

test('mini launch uses tokenless cloud admission and opens the gate on revocation', async t => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  const original = new Map([configPath, apiPath, serverPath].map(path => [path, require.cache[path]]));
  require.cache[configPath] = { exports: {
    appId: 'wx0d1335302a36aa18', envId: 'combined-pony-d8g6eu28363d20b29',
    functionName: 'sencheWarehouse', workspaceId: '65bfcd63b4754c74', mode: 'production',
  } };
  for (const path of [apiPath, serverPath]) delete require.cache[path];
  const calls = [], routes = [];
  let revoked = false;
  const session = {
    user: { id: 'u', name: 'User' }, permissions: ['sample:list:view'], menus: [], roleIds: ['internal_buyer'],
  };
  Object.assign(globalThis, {
    getCurrentPages: () => [{ route: 'pages/samples/index' }],
    wx: {
      reLaunch: ({ url }) => routes.push(url),
      cloud: { callFunction: async ({ data }) => {
        calls.push(data);
        if (data.action === 'auth.mpSession') return { result: { ok: true, data: session } };
        if (revoked) return { result: { ok: false, status: 401, code: 'ACCOUNT_DISABLED', message: 'disabled' } };
        if (['samples.list', 'master.categories.lookup', 'master.suppliers.lookup', 'master.shelves.lookup'].includes(data.action))
          return { result: { ok: true, data: { rows: [] } } };
        throw new Error('unexpected ' + data.action);
      } },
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
  assert.equal(calls.filter(call => call.action === 'auth.mpSession').length, 1);
  assert.equal(calls.every(call => !('access_token' in call)), true);
  assert.equal(api.hasPerm('sample:list:view'), true);
  revoked = true;
  await assert.rejects(api.getSnapshot(), { code: 'ACCOUNT_DISABLED' });
  assert.equal(api.hasPerm('sample:list:view'), false);
  assert.equal(api.authReason(), 'ACCOUNT_DISABLED');
  assert.deepEqual(routes, ['/pages/auth-gate/index']);
  const gateReasons = [];
  globalThis.getCurrentPages = () => [{ route: 'pages/auth-gate/index', showReason: code => gateReasons.push(code) }];
  api.clearSession('INVITE_REQUIRED');
  assert.deepEqual(gateReasons, ['INVITE_REQUIRED']);
});

test('admission failures always offer the invitation gate instead of forcing an exit', () => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  const original = new Map([configPath, serverPath].map(path => [path, require.cache[path]]));
  require.cache[configPath] = { exports: {
    appId: 'wx0d1335302a36aa18', envId: 'combined-pony-d8g6eu28363d20b29', functionName: 'sencheWarehouse',
  } } as NodeModule;
  delete require.cache[serverPath];
  const routes: string[] = [];
  Object.assign(globalThis, {
    getCurrentPages: () => [],
    wx: { reLaunch: ({ url }: { url: string }) => routes.push(url) },
  });
  const server = require(serverPath);
  try {
    for (const code of ['INVITE_REQUIRED', 'INVITE_EXPIRED', 'ACCOUNT_DISABLED']) server.clearSession(code);
    assert.deepEqual(routes, ['/pages/auth-gate/index']);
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
