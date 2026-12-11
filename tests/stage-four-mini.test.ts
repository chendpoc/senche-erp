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
  const bridges: { name: string; data: unknown; config?: { env: string } }[] = [];
  Object.assign(globalThis, { wx: {
    cloud: { callFunction: async (input: { name: string; data: unknown; config?: { env: string } }) => {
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
    assert.deepEqual(bridges[0].config, { env: 'combined-pony-d8g6eu28363d20b29' });
    assert.equal(requests[0].url, 'http://127.0.0.1:9000/api/auth/wechat');
    assert.deepEqual(requests[0].data, { assertion: 'signed-proof' });
    assert.equal(requests.filter(row => row.url.endsWith('/auth/refresh')).length, 1);
    assert.equal(requests.filter(row => row.url.endsWith('/samples')).length, 2);
    assert.equal(requests.at(-1)?.header.Authorization, 'Bearer ' + 'a'.repeat(64));
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});

test('mini auth accepts a pre-parsed JSON response object', async () => {
  loadConfig();
  Object.assign(globalThis, {
    getCurrentPages: () => [{ route: 'pages/samples/index' }],
    wx: {
      cloud: { callFunction: async () => ({ result: { assertion: 'signed-proof' } }) },
      request: async () => ({ statusCode: 401, data: { ok: false, code: 'PHONE_REQUIRED', message: '请授权微信手机号' } }),
      reLaunch: () => {},
    },
  });
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[path];
  const server = require(path);
  try {
    await assert.rejects(server.startSession(), { code: 'PHONE_REQUIRED' });
  } finally {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
  }
});

test('mini auth waits for callback-based wx.request responses', async () => {
  loadConfig();
  Object.assign(globalThis, { wx: {
    cloud: { callFunction: async () => ({ result: { assertion: 'signed-proof' } }) },
    request: (input: { success: (response: unknown) => void }) => {
      setTimeout(() => input.success({ statusCode: 200, data: JSON.stringify({ ok: true, data: sessionData() }) }), 5);
      return {};
    },
    reLaunch: () => { throw new Error('unexpected auth gate redirect'); },
  } });
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[path];
  const server = require(path);
  try {
    await server.startSession();
    assert.equal(server.currentUser().id, 'admin');
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});

test('mini auth preserves wx.request failure details', async () => {
  loadConfig();
  Object.assign(globalThis, {
    getCurrentPages: () => [{ route: 'pages/samples/index' }],
    wx: {
      cloud: { callFunction: async () => ({ result: { assertion: 'signed-proof' } }) },
      request: (input: { fail: (error: unknown) => void }) => {
        input.fail({ errMsg: 'request:fail url not in domain list' });
        return {};
      },
      reLaunch: () => {},
    },
  });
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[path];
  const server = require(path);
  try {
    await assert.rejects(server.startSession(), error => {
      assert.equal(error.code, 'UNAVAILABLE');
      assert.match(error.message, /url not in domain list/);
      return true;
    });
  } finally {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
  }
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
    hasPerm: (code: string) => code === 'sample:location:update',
  });
  delete require.cache[require.resolve('../apps/miniprogram/services/warehouse-api.js')];
  const warehouse = require('../apps/miniprogram/services/warehouse-api.js');
  const state = await warehouse.getSnapshot();
  assert.equal(state.samples[0].status, 'sealed');
  assert.deepEqual(state.samples[0].tags, ['已核实']);
  assert.deepEqual(state.samples[0].units, []);
  await warehouse.saveSample({ ...state.samples[0], verified: true }, 'sample', 'request-1');
  const update = calls.find(row => row.path === 'samples/sample' && row.options.method === 'PATCH');
  const updateBody = update?.options.body as Record<string, unknown>;
  assert.equal(updateBody.version, 3);
  assert.equal(updateBody.shelfId, 'shelf');
  assert.equal(updateBody.status, 'sealed');
  assert.equal(updateBody.supplierId, 'supplier');
  assert.equal(updateBody.categoryId, 'cat');
  assert.equal(updateBody.quantity, 2);
  assert.deepEqual(updateBody.tags, ['已核实']);
  assert.equal(updateBody.parameters, '参数');
  assert.equal(updateBody.notes, '');
  assert.equal(updateBody.verified, undefined);
  const batches = await warehouse.registerReceipts([{ id: 'sample', quantity: 2, expectedQuantity: 5, shelfId: 'shelf' }], 'receive-1');
  assert.equal(calls.some(row => row.path === 'inbound/confirm'), false);
  assert.equal(batches[0].receiptBatchId, 'receipt');
  const confirmed = await warehouse.confirmReceipts(batches, 'receive-1');
  assert.equal(confirmed[0].remainingQuantity, 3);
  assert.equal(calls.filter(row => row.path === 'inbound/confirm').length, 1);
  assert.equal(calls.find(row => row.path === 'inbound/receipts')?.options.key, 'receive-1:sample');
  assert.equal(calls.find(row => row.path === 'inbound/confirm')?.options.key, 'receive-1:sample:confirm');
});


test('mini downloads refresh an expired token and retry the same file', async () => {
  loadConfig();
  const downloads: { url: string; header: Record<string, string> }[] = [];
  Object.assign(globalThis, { wx: {
    cloud: { callFunction: async () => ({ result: { assertion: 'signed-proof' } }) },
    request: async (input: { url: string }) => {
      if (input.url.endsWith('/auth/wechat') || input.url.endsWith('/auth/refresh'))
        return { statusCode: 200, data: JSON.stringify({ ok: true, data: sessionData() }) };
      throw new Error('unexpected request ' + input.url);
    },
    downloadFile: (input: { url: string; header: Record<string, string>; success: (response: unknown) => void }) => {
      downloads.push(input);
      setTimeout(() => input.success(downloads.length === 1 ? { statusCode: 401 } : { statusCode: 200, tempFilePath: '/tmp/ledger.xlsx' }), 0);
      return {};
    },
    reLaunch: () => { throw new Error('unexpected auth gate redirect'); },
  } });
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[path];
  const server = require(path);
  try {
    await server.startSession();
    const file = await server.download('excel/ledger', '样品台账.xlsx');
    assert.equal(file.path, '/tmp/ledger.xlsx');
    assert.equal(downloads.length, 2);
    assert.equal(downloads[0].url, downloads[1].url);
    assert.equal(downloads[1].header.Authorization, 'Bearer ' + 'a'.repeat(64));
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});

test('mini detail sums confirmed batches and recovers real operation results', async () => {
  loadConfig();
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[serverPath];
  const server = require(serverPath);
  const calls: string[] = [];
  Object.assign(server, {
    call: async (path: string) => {
      calls.push(path);
      if (path === 'samples/sample') return {
        id: 'sample', code: 'S1', name: '通用样品', status: 'stored', categoryId: 'cat', version: 4,
        ownerId: 'owner', ownerName: '负责人', submitterId: 'buyer', submitterName: '买手',
        material: { quantity: 10 },
      };
      if (path.startsWith('inbound/receipts?sampleId=sample')) return { rows: [
        { id: 'r1', state: 'confirmed', quantity: 2, original_shelf_id: 'a', confirmed_at: '2026-01-01', confirmed_by: 'operator' },
        { id: 'r2', state: 'pending', quantity: 3 },
        { id: 'r3', state: 'confirmed', quantity: 4, original_shelf_id: 'b', confirmed_at: '2026-01-02', confirmed_by: 'operator' },
      ] };
      if (path === 'operations/create-1') return {
        status: 'found', operation: 'samples.create', canOpen: false, result: { id: 'sample', version: 1 },
      };
      if (path === 'operations/receive-1%3Asample') return {
        status: 'found', operation: 'inbound.receipts', result: { id: 'r1', version: 1, quantity: 2 },
      };
      if (path === 'operations/receive-1%3Asample%3Aconfirm') return { status: 'absent' };
      throw new Error('unexpected ' + path);
    },
    currentUser: () => ({ id: 'admin', name: '管理员' }),
    roleIds: () => ['super_admin'], permissions: () => [], hasPerm: () => false,
  });
  delete require.cache[require.resolve('../apps/miniprogram/services/warehouse-api.js')];
  const warehouse = require('../apps/miniprogram/services/warehouse-api.js');
  const scope = { id: 'workspace', memberId: 'admin', accountId: 'admin' };
  try {
    const detail = await warehouse.getSample('sample');
    assert.equal(detail.sample.receivedQuantity, 6);
    assert.equal(detail.sample.remainingQuantity, 4);
    assert.equal(detail.sample.stockQuantity, 6);
    assert.equal(detail.sample.receipts.length, 3);
    assert.equal(detail.sample.ownerName, '负责人');
    assert.equal(detail.sample.submitterName, '买手');
    assert.deepEqual(detail.sample.units, []);
    const created = await warehouse.getCreateRequestResult('create-1', scope);
    assert.equal(created.status, 'committed');
    assert.equal(created.id, 'sample');
    assert.equal(created.canOpen, false);
    const receipt = await warehouse.receiptResult('receive-1', [{ id: 'sample', quantity: 2, shelfId: 'a' }]);
    assert.equal(receipt.status, 'found');
    assert.equal(receipt.phase, 'registered');
    assert.equal(receipt.result[0].receiptBatchId, 'r1');
    assert.ok(calls.includes('operations/receive-1%3Asample%3Aconfirm'));
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});


test('mini drafts hide sensitive fields and clear local slots after create permission is revoked', async () => {
  loadConfig();
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  delete require.cache[serverPath];
  const server = require(serverPath);
  let canCreate = true;
  Object.assign(server, {
    currentUser: () => ({ id: 'admin', name: '管理员' }),
    roleIds: () => ['warehouse_operator'],
    permissions: () => [],
    hasPerm: (code: string) => code === 'sample:record:create' && canCreate,
    call: async (path: string) => {
      if (path === 'samples?pageSize=200' || path.endsWith('/lookup')) return { rows: [] };
      throw new Error('unexpected ' + path);
    },
  });
  delete require.cache[require.resolve('../apps/miniprogram/services/warehouse-api.js')];
  const warehouse = require('../apps/miniprogram/services/warehouse-api.js');
  const values = new Map<string, unknown>();
  Object.assign(globalThis, { wx: {
    setStorageSync: (key: string, value: unknown) => { values.set(key, value); },
    getStorageSync: (key: string) => values.get(key),
    removeStorageSync: (key: string) => { values.delete(key); },
    getStorageInfoSync: () => ({ keys: [...values.keys()] }),
  } });
  const expected = { user: { id: 'admin' }, draftTypeId: '' };
  const scope = { id: 'workspace', memberId: 'admin', accountId: 'admin' };
  try {
    await warehouse.saveDraft({ name: '样品', cost: 10, contact: '保密' }, expected);
    assert.equal((await warehouse.getDraft(expected)).cost, undefined);
    assert.equal((await warehouse.getDraft(expected)).contact, undefined);
    const pending = warehouse.savePendingCreate({ workspace: scope, requestId: 'create-1', fields: { name: '样品', cost: 10 } });
    assert.equal(pending.sensitiveHidden, true);
    assert.equal(warehouse.readPendingCreate(scope).fields.cost, undefined);
    values.set('senche.draft.admin.', { name: '旧敏感草稿', cost: 99, contact: '旧联系人' });
    values.set('senche.pending.wx0d1335302a36aa18.workspace.admin.admin', {
      requestId: 'old-sensitive', fields: { name: '样品', cost: 99, contact: '旧联系人' },
    });
    await warehouse.getSnapshot();
    const rawDraft = values.get('senche.draft.admin.') as Record<string, unknown>;
    const rawPending = values.get('senche.pending.wx0d1335302a36aa18.workspace.admin.admin') as {
      fields: Record<string, unknown>; sensitiveHidden: boolean;
    };
    assert.equal(rawDraft.cost, undefined);
    assert.equal(rawDraft.contact, undefined);
    assert.equal(rawPending.fields.cost, undefined);
    assert.equal(rawPending.sensitiveHidden, true);
    assert.equal(warehouse.readPendingCreate(scope).sensitiveHidden, true);
    await warehouse.getSnapshot();
    assert.equal(warehouse.readPendingCreate(scope).sensitiveHidden, true);
    canCreate = false;
    assert.equal(await warehouse.getDraft(expected), null);
    assert.equal(values.size, 0);
  } finally { Reflect.deleteProperty(globalThis, 'wx'); }
});
