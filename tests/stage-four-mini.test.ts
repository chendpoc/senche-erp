import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

function loadConfig() {
  const path = require.resolve('../apps/miniprogram/config/cloudbase.js');
  require.cache[path] = {
    id: path, filename: path, loaded: true,
    exports: {
      appId: 'wx0d1335302a36aa18', envId: 'combined-pony-d8g6eu28363d20b29',
      apiOrigin: 'http://127.0.0.1:9000', workspaceId: '65bfcd63b4754c74', mode: 'production',
    },
  } as NodeModule;
}
function sessionData() {
  return {
    access_token: 'a'.repeat(64), refresh_token: 'b'.repeat(64), expires_in: 900,
    user: { id: 'admin', name: '管理员' }, permissions: ['sample:list:view', 'sample:record:update', 'sample:verify'],
    menus: [], roleIds: ['super_admin'],
  };
}

test('mini authBridge signs in through Nest and refreshes a revoked request once', async () => {
  loadConfig();
  const requests: { url: string; method?: string; header: Record<string, string>; data: unknown }[] = [];
  const bridges: { name: string; data: unknown }[] = [];
  Object.assign(globalThis, { wx: {
    cloud: { callFunction: async (input: { name: string; data: unknown }) => {
      bridges.push(input);
      return { result: { assertion: 'signed-proof' } };
    } },
    request: async (input: { url: string; method?: string; header: Record<string, string>; data: unknown }) => {
      requests.push(input);
      if (input.url.endsWith('/auth/wechat')) return { statusCode: 200, data: JSON.stringify({ ok: true, data: sessionData() }) };
      if (input.url.endsWith('/auth/refresh')) return { statusCode: 200, data: JSON.stringify({ ok: true, data: sessionData() }) };
      if (input.url.endsWith('/samples') && requests.filter(row => row.url.endsWith('/samples')).length === 1)
        return { statusCode: 401, data: JSON.stringify({ ok: false, code: 'SESSION_REVOKED', message: 'revoked' }) };
      return { statusCode: 200, data: JSON.stringify({ ok: true, data: { rows: [] } }) };
    },
    reLaunch: () => { throw new Error('unexpected auth gate redirect'); },
  } });
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[path];
  const server = require(path);
  try {
    await server.startSession();
    await server.call('samples');
    assert.equal(bridges.length, 1);
    assert.equal(bridges[0].name, 'authBridge');
    assert.equal(requests[0].url, 'http://127.0.0.1:9000/api/auth/wechat');
    assert.deepEqual(requests[0].data, { assertion: 'signed-proof' });
    assert.equal(requests.filter(row => row.url.endsWith('/auth/refresh')).length, 1);
    assert.equal(requests.filter(row => row.url.endsWith('/samples')).length, 2);
    assert.equal(requests.at(-1)?.header.Authorization, 'Bearer ' + 'a'.repeat(64));
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});

test('mini compatibility maps samples and separates receipt registration from confirmation', async () => {
  loadConfig();
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[serverPath];
  const server = require(serverPath);
  const calls: { path: string; options: Record<string, unknown> }[] = [];
  Object.assign(server, {
    call: async (path: string, options: Record<string, unknown> = {}) => {
      calls.push({ path, options });
      if (path === 'samples?pageSize=200') return { rows: [{ id: 'sample', code: 'S1', productCode: 'FO-1', name: '样品', status: 'sealed', categoryId: 'cat', supplierId: 'supplier', deliveryMode: 'onsite', version: 3, shelfId: 'shelf', tags: ['已核实'], verified: true, material: { quantity: 2, parameters: '参数' } }] };
      if (path === 'master/categories/lookup') return { rows: [{ id: 'cat', name: '品类', codePrefix: 'FO' }] };
      if (path === 'master/suppliers/lookup') return { rows: [{ id: 'supplier', name: '供应商' }] };
      if (path === 'master/shelves/lookup') return { rows: [{ id: 'shelf', name: 'A-01' }] };
      if (path === 'inbound/receipts') return { id: 'receipt', version: 1 };
      if (path === 'inbound/confirm') return { id: 'receipt', state: 'confirmed' };
      if (path === 'samples/sample') return { id: 'sample', version: 3 };
      throw new Error('unexpected ' + path);
    },
    currentUser: () => ({ id: 'admin', name: '管理员' }),
    roleIds: () => ['super_admin'],
    permissions: () => ['sample:list:view', 'sample:record:update', 'sample:verify'],
    hasPerm: () => false,
  });
  delete require.cache[require.resolve('../apps/miniprogram/services/warehouse-api.js')];
  const warehouse = require('../apps/miniprogram/services/warehouse-api.js');
  const state = await warehouse.getSnapshot();
  assert.equal(state.samples[0].status, 'sealed');
  assert.deepEqual(state.samples[0].tags, ['已核实']);
  assert.deepEqual(state.samples[0].units, []);
  await warehouse.saveSample({ ...state.samples[0], verified: true }, 'sample', 'request-1');
  const update = calls.find(row => row.path === 'samples/sample' && row.options.method === 'PATCH');
  assert.deepEqual(update?.options.body, { version: 3, name: '样品', shelfId: 'shelf', status: 'sealed', tags: ['已核实'], parameters: '参数', notes: '', verified: true });
  const batches = await warehouse.registerReceipts([{ id: 'sample', quantity: 2, shelfId: 'shelf' }], 'receive-1');
  assert.equal(calls.some(row => row.path === 'inbound/confirm'), false);
  assert.equal(batches[0].receiptBatchId, 'receipt');
  await warehouse.confirmReceipts(batches, 'receive-1');
  assert.equal(calls.filter(row => row.path === 'inbound/confirm').length, 1);
  assert.equal(calls.find(row => row.path === 'inbound/receipts')?.options.key, 'receive-1/sample');
  assert.equal(calls.find(row => row.path === 'inbound/confirm')?.options.key, 'receive-1/sample/confirm');
});
