import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
const cloudbasePath = require.resolve('../apps/miniprogram/services/cloudbase.js');
const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
const manifest = {
  appId: 'wx0d1335302a36aa18',
  envId: 'combined-pony-d8g6eu28363d20b29',
  functionName: 'sencheWarehouse',
  workspaceId: '65bfcd63b4754c74',
  mode: 'production',
  sourceSha: 'a'.repeat(40),
};

function loadServer(transport: 'cloud' | 'http', wx: unknown) {
  require.cache[configPath] = {
    id: configPath, filename: configPath, loaded: true,
    exports: { ...manifest, apiOrigin: 'http://127.0.0.1:9000', adminUrl: 'https://senche.space/mini' },
  } as NodeModule;
  delete require.cache[cloudbasePath];
  delete require.cache[serverPath];
  const input = wx as { cloud?: { callFunction?: (request: unknown) => unknown } };
  Object.assign(globalThis, { wx: {
    ...input,
    getAccountInfoSync: () => ({ miniProgram: { appId: manifest.appId } }),
    cloud: {
      ...input.cloud,
      init() {},
    },
  } });
  return require(serverPath);
}

function sessionData() {
  return {
    expires_in: 900,
    user: { id: 'admin', name: '管理员' },
    permissions: ['sample:list:view', 'sample:record:create'],
    menus: [],
    roleIds: ['super_admin'],
  };
}

test('cloud call maps every mini program REST route to its stage action', async t => {
  const events: { action: string; args: unknown[] }[] = [];
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        events.push({ action: data.action, args: data.args });
        return { result: { ok: true, data: {} } };
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  const create = { name: '样品', supplierId: 'supplier', categoryId: 'category', deliveryMode: 'courier', material: { quantity: 1 } };
  const update = { version: 2, name: '更新' };
  const cases: [string, Record<string, unknown> | undefined, string, unknown[]][] = [
    ['samples?pageSize=200', undefined, 'samples.list', [{ pageSize: 200 }]],
    ['samples/pool?page=2&pageSize=200', undefined, 'samples.pool', [{ page: 2, pageSize: 200 }]],
    ['samples', { method: 'POST', body: create }, 'samples.create', [create, 'test-key']],
    ['samples/sample%2Done', undefined, 'samples.detail', [{ id: 'sample-one' }]],
    ['samples/sample', { method: 'PATCH', body: update }, 'samples.update', [{ ...update, id: 'sample' }, 'test-key']],
    ['samples/sample/archive', { method: 'POST', body: { version: 2 } }, 'samples.archive', [{ id: 'sample', version: 2 }, 'test-key']],
    ['samples/reassign', { method: 'POST', body: { fromUserId: 'a', toUserId: 'b', samples: [{ id: 'sample', version: 2 }] } }, 'samples.reassign', [{ fromUserId: 'a', toUserId: 'b', samples: [{ id: 'sample', version: 2 }] }, 'test-key']],
    ['inbound/receipts?sampleId=sample%2Done&limit=200', undefined, 'inbound.batches', [{ sampleId: 'sample-one', limit: 200 }]],
    ['inbound/receipts', { method: 'POST', body: { sampleId: 'sample', quantity: 1 } }, 'inbound.receipts', [{ sampleId: 'sample', quantity: 1 }, 'test-key']],
    ['inbound/preparation?sampleId=sample%2Done', undefined, 'inbound.preparation.list', [{sampleId:'sample-one'}]],
    ['inbound/preparation', {method:'POST',body:{sampleId:'sample-one',action:'ready'}}, 'inbound.preparation.save', [{sampleId:'sample-one',action:'ready'},'test-key']],
    ['inbound/inspect', { method: 'POST', body: { receiptBatchId: 'receipt', version: 1, outcome: 'failed', reason: '破损' } }, 'inbound.inspect', [{ receiptBatchId: 'receipt', version: 1, outcome: 'failed', reason: '破损' }, 'test-key']],
    ['inbound/assign-shelf', { method: 'POST', body: { receiptBatchId: 'receipt', version: 3, shelfId: 'shelf' } }, 'inbound.assignShelf', [{ receiptBatchId: 'receipt', version: 3, shelfId: 'shelf' }, 'test-key']],
    ['inbound/confirm', { method: 'POST', body: { receiptBatchId: 'receipt', version: 1, shelfId: 'shelf' } }, 'inbound.confirm', [{ receiptBatchId: 'receipt', version: 1, shelfId: 'shelf' }, 'test-key']],
    ['inbound/claim', { method: 'POST', body: { receiptBatchId: 'receipt', sampleId: 'sample', version: 1 } }, 'inbound.claim', [{ receiptBatchId: 'receipt', sampleId: 'sample', version: 1 }, 'test-key']],
    ['master/categories/lookup', undefined, 'master.categories.lookup', [{}]],
    ['master/suppliers/lookup', undefined, 'master.suppliers.lookup', [{}]],
    ['master/shelves/lookup', undefined, 'master.shelves.lookup', [{}]],
    ['master/categories', { method: 'POST', body: { name: '品类' } }, 'master.categories.create', [{ name: '品类' }, 'test-key']],
    ['master/categories/category', undefined, 'master.categories.get', [{ id: 'category' }]],
    ['master/categories/category', { method: 'PATCH', body: { name: '新品类', version: 1 } }, 'master.categories.update', [{ id: 'category', name: '新品类', version: 1 }, 'test-key']],
    ['master/categories/category', { method: 'DELETE', body: { version: 1 } }, 'master.categories.delete', [{ id: 'category', version: 1 }, 'test-key']],
    ['master/shelves', { method: 'POST', body: { name: 'A-01', code: 'A-01' } }, 'master.shelves.create', [{ name: 'A-01', code: 'A-01' }, 'test-key']],
    ['master/shelves/shelf', undefined, 'master.shelves.get', [{ id: 'shelf' }]],
    ['master/shelves/shelf', { method: 'PATCH', body: { name: 'A-02', version: 1 } }, 'master.shelves.update', [{ id: 'shelf', name: 'A-02', version: 1 }, 'test-key']],
    ['master/shelves/shelf', { method: 'DELETE', body: { version: 1 } }, 'master.shelves.delete', [{ id: 'shelf', version: 1 }, 'test-key']],
    ['qrcode/resolve?code=SENCHE%3ASQ1%3Aabc%26def&mode=presentation', undefined, 'qrcode.resolve', [{ code: 'SENCHE:SQ1:abc&def', mode: 'presentation' }]],
    ['audit?objectId=sample&pageSize=100', undefined, 'audit.list', [{ objectId: 'sample', pageSize: 100 }]],
    ['operations/create%3A1', undefined, 'operations.result', [{ key: 'create:1' }]],
    ['excel/reserve', { method: 'POST' }, 'excel.reserveImport', [{}]],
    ['excel/preview', { method: 'POST', body: { fileId: 'cloud://storage/file.xlsx', ticket: 'ticket' } }, 'excel.previewImport', [{ fileId: 'cloud://storage/file.xlsx', ticket: 'ticket' }, 'test-key']],
    ['excel/commit', { method: 'POST', body: { jobId: 'job', commitMode: 'atomic' } }, 'excel.commitImport', [{ jobId: 'job', commitMode: 'atomic' }, 'test-key']],
    ['me/profile', undefined, 'profile.get', [{}]],
    ['me/profile', { method: 'PATCH', body: { name: '林悦', phone: '13800138000', department: '家居生活组', position: '买手' } }, 'profile.update', [{ name: '林悦', phone: '13800138000', department: '家居生活组', position: '买手' }, 'test-key']],
    ['auth/web-code', { method: 'POST' }, 'issueWebLogin', []],
    ['rbac/users?pageSize=200', undefined, 'rbac.users.list', [{ pageSize: 200 }]],
    ['rbac/users', { method: 'POST', body: { name: '买手', dept_id: 'root', status: 'active', role_ids: ['external_buyer'] } }, 'rbac.users.create', [{ name: '买手', dept_id: 'root', status: 'active', role_ids: ['external_buyer'] }, 'test-key']],
    ['rbac/users/user', { method: 'PATCH', body: { version: 1, status: 'disabled', role_ids: ['external_buyer'] } }, 'rbac.users.update', [{ id: 'user', version: 1, status: 'disabled', role_ids: ['external_buyer'] }, 'test-key']],
  ];
  for (const [path, options, action, args] of cases) {
    events.length = 0;
    await server.call(path, { ...options, key: options?.method ? 'test-key' : undefined, auth: false });
    assert.deepEqual(events, [{ action, args }], path);
  }
  events.length = 0;
  await assert.rejects(server.call('excel/unknown', { auth: false }), { code: 'ACTION_UNKNOWN', status: 400 });
  await assert.rejects(server.call('samples?page=1&page=2', { auth: false }), { code: 'INVALID_ARGUMENT', status: 400 });
  assert.equal(events.length, 0);
});

test('cloud call opens the gate on revocation without refreshing or replaying a write', async t => {
  const events: { action: string; args: unknown[]; access_token?: string; releaseSha?: string }[] = [];
  let updates = 0;
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[]; access_token?: string; releaseSha?: string } }) => {
        events.push(data);
        if (data.action === 'auth.mpSession') return { result: { ok: true, data: sessionData() } };
        if (data.action === 'samples.update' && updates++ === 0)
          return { result: { ok: false, status: 401, code: 'SESSION_REVOKED', message: 'revoked' } };
        return { result: { ok: true, data: { id: 'sample', version: 3 } } };
      },
    },
    reLaunch: () => {},
  });
  Object.assign(globalThis, { getCurrentPages: () => [{ route: 'pages/samples/index' }] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  await assert.rejects(server.call('samples/sample', { method: 'PATCH', key: 'update-1', body: { version: 2, name: '更新' } }), { code: 'SESSION_REVOKED' });
  assert.deepEqual(events.map(event => event.action), ['auth.mpSession', 'samples.update']);
  assert.equal(events[1].args[1], 'update-1');
  assert.equal('access_token' in events[1], false);
  assert.ok(events.every(event => !('releaseSha' in event) && !('sourceSha' in event)));
});

test('deleted accounts return to the gate on direct uploads and stay there on retry', async t => {
  const routes: string[] = [];
  let deleted = false;
  const server = loadServer('cloud', {
    cloud: { callFunction: async () => ({ result: deleted
      ? { ok: false, status: 401, code: 'ACCOUNT_DISABLED' }
      : { ok: true, data: sessionData() } }) },
    reLaunch: ({ url }: { url: string }) => routes.push(url),
  });
  Object.assign(globalThis, { getCurrentPages: () => [{ route: routes.length ? 'pages/auth-gate/index' : 'pages/sample-form/index' }] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  deleted = true;
  await assert.rejects(server.callAction('reserveSamplePhoto', []), { code: 'ACCOUNT_DISABLED' });
  await assert.rejects(server.startSession(), { code: 'ACCOUNT_DISABLED' });
  assert.deepEqual(routes, ['/pages/auth-gate/index']);
});

test('business reads use cloud actions without an HTTP fallback', async t => {
  const events: { action: string }[] = [];
  const server = loadServer('cloud', {
    cloud: { callFunction: async ({ data }: { data: { action: string } }) => {
      events.push({ action: data.action });
      return { result: { ok: true, data: { rows: [] } } };
    } },
    request: async () => { throw new Error('HTTP fallback is forbidden'); },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.call('samples?pageSize=200', { auth: false });
  assert.deepEqual(events, [{ action: 'samples.list' }]);
});

test('logout revokes the current token and returns to the authorization gate', async t => {
  const events: { action: string; args: unknown[] }[] = [];
  const routes: string[] = [];
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        events.push({ action: data.action, args: data.args });
        if (data.action === 'auth.mpSession') return { result: { ok: true, data: sessionData() } };
        return { result: { ok: true, data: {} } };
      },
    },
    reLaunch: ({ url }: { url: string }) => routes.push(url),
  });
  Object.assign(globalThis, { getCurrentPages: () => [{ route: 'pages/samples/index' }] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  await server.logout();
  assert.equal(events.at(-1)?.action, 'auth.logout');
  assert.equal(server.sessionReady(), false);
  assert.deepEqual(routes, ['/pages/auth-gate/index']);
});

test('member status reads the existing user list before updating its version', async () => {
  const server = require(serverPath);
  const calls: [string, Record<string, unknown>][] = [];
  Object.assign(server, {
    call: async (path: string, options: Record<string, unknown> = {}) => {
      calls.push([path, options]);
      if (path === 'rbac/users?pageSize=200') return { rows: [{ id: 'user', version: 4, role_ids: ['external_buyer'] }] };
      return { id: 'user', version: 5 };
    },
  });
  const warehousePath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  delete require.cache[warehousePath];
  const warehouse = require(warehousePath);
  await warehouse.setMemberActive('user', false);
  assert.deepEqual(calls, [
    ['rbac/users?pageSize=200', {}],
    ['rbac/users/user', { method: 'PATCH', body: { version: 4, status: 'disabled', role_ids: ['external_buyer'] } }],
  ]);
});

test('photo upload sends the original file directly without preprocessing or base64 fallback', async t => {
  const calls: { action: string; args: unknown[] }[] = [];
  const uploads: { cloudPath: string; filePath: string }[] = [];
  let directEnabled = true;
  let loseFinalizeResponse = false;
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        calls.push(data);
        if (data.action === 'reserveSamplePhoto') {
          return directEnabled
            ? { result: { ok: true, data: { cloudPath: 'incoming/signed.upload' } } }
            : { result: { ok: false, code: 'SETUP', status: 503, message: '直传未启用' } };
        }
        if (data.action === 'finalizeSamplePhoto') {
          if (loseFinalizeResponse) {
            loseFinalizeResponse = false;
            throw new Error('response lost');
          }
          return { result: { ok: true, data: { fileId: 'cloud://sealed/photo.jpg' } } };
        }
        throw new Error('unexpected action: ' + data.action);
      },
      uploadFile: async (options: { cloudPath: string; filePath: string }) => {
        uploads.push(options);
        return { fileID: 'cloud://staged/photo.jpg' };
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  const scope = { id: 'workspace', accountId: 'account', memberId: 'member' };
  const fileId = await server.uploadPhoto({ filePath: '/tmp/original.jpg', requestId: 'request-1', sampleId: '', scope });
  assert.equal(fileId, 'cloud://sealed/photo.jpg');
  assert.deepEqual(uploads, [{ cloudPath: 'incoming/signed.upload', filePath: '/tmp/original.jpg' }]);
  assert.deepEqual(calls.map(call => call.action), ['reserveSamplePhoto', 'finalizeSamplePhoto']);

  calls.length = 0;
  uploads.length = 0;
  loseFinalizeResponse = true;
  const retry = { filePath: '/tmp/original.jpg', requestId: 'request-retry', sampleId: '', scope };
  await assert.rejects(server.uploadPhoto(retry), { code: 'UNAVAILABLE' });
  assert.equal(await server.uploadPhoto(retry), fileId);
  assert.deepEqual(calls.map(call => [call.action, call.args[0]]), [
    ['reserveSamplePhoto', retry.requestId],
    ['finalizeSamplePhoto', retry.requestId],
    ['reserveSamplePhoto', retry.requestId],
    ['finalizeSamplePhoto', retry.requestId],
  ]);
  assert.equal(uploads.length, 2);

  directEnabled = false;
  calls.length = 0;
  uploads.length = 0;
  await assert.rejects(
    server.uploadPhoto({ filePath: '/tmp/original.jpg', requestId: 'request-2', sampleId: '', scope }),
    { code: 'SETUP' },
  );
  assert.deepEqual(uploads, []);
  assert.equal(calls.some(call => call.action === 'uploadImage'), false);
});

for (const action of ['auth.inviteRedeem', 'auth.mpSession']) {
  test(`a delayed photo result is discarded when ${action} changes the member`, async t => {
    let resolveFinalize!: (reply: unknown) => void;
    let signalFinalize!: () => void;
    let memberId = 'admin';
    const finalizing = new Promise<void>(resolve => { signalFinalize = resolve; });
    const server = loadServer('cloud', {
      cloud: {
        callFunction: async ({ data }: { data: { action: string } }) => {
          switch (data.action) {
            case 'auth.mpSession':
            case 'auth.inviteRedeem':
              return { result: { ok: true, data: { ...sessionData(), user: { id: memberId, name: '成员' } } } };
            case 'reserveSamplePhoto':
              return { result: { ok: true, data: { cloudPath: 'incoming/signed.upload' } } };
            case 'finalizeSamplePhoto':
              signalFinalize();
              return new Promise(resolve => { resolveFinalize = resolve; });
            default:
              throw new Error('unexpected action: ' + data.action);
          }
        },
        uploadFile: async () => ({ fileID: 'cloud://staged/photo.jpg' }),
      },
    });
    t.after(() => {
      Reflect.deleteProperty(globalThis, 'wx');
      for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
    });
    await server.startSession();
    const upload = server.uploadPhoto({
      filePath: '/tmp/original.jpg',
      requestId: 'request-1',
      scope: { id: 'workspace', accountId: 'account', memberId: 'admin' },
    });
    await finalizing;
    memberId = 'new-member';
    if (action === 'auth.mpSession') await server.startSession();
    else await server.redeemInvite('invite');
    resolveFinalize({ result: { ok: true, data: { fileId: 'cloud://sealed/photo.jpg' } } });
    await assert.rejects(upload, { code: 'SESSION_REVOKED', status: 401 });
    assert.equal(server.currentUser().id, 'new-member');
  });
}

test('Excel sends the original file to native storage and rejects an upload returned to a different member', async t => {
  const attempts: { cloudPath: string; filePath: string }[] = [];
  let memberId = 'admin';
  let finishUpload!: () => void;
  let signalUpload!: () => void;
  const uploading = new Promise<void>(resolve => { signalUpload = resolve; });
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string } }) => {
        if (data.action === 'excel.reserveImport') {
          return { result: { ok: true, data: {
            cloudPath: 'incoming/workbook.xlsx', fileId: 'cloud://reserved/workbook.xlsx', ticket: 'owner-ticket',
          } } };
        }
        return { result: { ok: true, data: { ...sessionData(), user: { id: memberId } } } };
      },
      uploadFile: async (options: { cloudPath: string; filePath: string }) => {
        attempts.push(options);
        if (attempts.length === 2) await new Promise<void>(resolve => {
          finishUpload = resolve;
          signalUpload();
        });
        return { fileID: 'cloud://returned/workbook.xlsx' };
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  assert.deepEqual(await server.uploadImportWorkbook('/tmp/workbook.xlsx', memberId), {
    fileId: 'cloud://returned/workbook.xlsx', ticket: 'owner-ticket',
  });
  assert.deepEqual(attempts, [{ cloudPath: 'incoming/workbook.xlsx', filePath: '/tmp/workbook.xlsx' }]);
  const pending = server.uploadImportWorkbook('/tmp/other.xlsx', memberId);
  await uploading;
  memberId = 'next-member';
  await server.redeemInvite('new-invite');
  finishUpload();
  await assert.rejects(pending, { code: 'SESSION_REVOKED', status: 401 });
});

test('sample photo links are only for display and an edit uploads only newly selected local files', async t => {
  const stored = 'cloud://private-storage/material/existing.png';
  const withoutPreview = 'cloud://private-storage/material/without-preview.png';
  const newFile = 'cloud://private-storage/material/new.png';
  const issuedUrl = 'https://storage.example.invalid/preview.png?signature=example';
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const server = loadServer('cloud', {});
  const calls: [string, { body?: Record<string, unknown> } | undefined][] = [];
  t.mock.method(server, 'call', async (path, options) => {
    calls.push([path, options]);
    if (path.startsWith('inbound/receipts')) return { rows: [] };
    if (options?.method === 'PATCH') return { id: 'sample-1' };
    return {
      id: 'sample-1', name: '样品', version: 3,
      material: { productImages: [stored, withoutPreview] },
      photoUrls: { [stored]: issuedUrl },
    };
  });
  const upload = t.mock.method(server, 'uploadPhoto', async () => newFile);
  delete require.cache[apiPath];
  const api = require(apiPath);
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [apiPath, configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });

  const result = await api.getSample('sample-1');
  assert.deepEqual(result.sample.images, [stored, withoutPreview]);
  assert.deepEqual(result.sample.imageUrls, [issuedUrl, '']);
  assert.equal(result.sample.thumbnailUrl, issuedUrl);

  const localPath = '/tmp/new.png';
  const uploaded = new Map();
  const scope = { id: 'workspace', memberId: 'member', accountId: 'account' };
  const context = { requestId: 'edit-1', sampleId: 'sample-1', scope };
  const paths = [...result.sample.images, localPath];
  const images = await api.uploadImages(paths, uploaded, undefined, context);
  assert.deepEqual(images, [stored, withoutPreview, newFile]);
  assert.deepEqual(await api.uploadImages(paths, uploaded, undefined, context), images);
  assert.deepEqual(upload.mock.calls.map(({ arguments: args }) => args), [[{
    filePath: localPath,
    requestId: 'edit-1',
    sampleId: 'sample-1',
    scope,
    beforeSend: undefined,
  }]]);
  await api.saveSample({ ...result.sample, images }, 'sample-1', 'edit-1');
  assert.deepEqual(calls.at(-1)?.[1]?.body?.productImages, [stored, withoutPreview, newFile]);
});

test('real sample export page sends the same ledger filters to preview and workbook without a scratch file', async t => {
  const actions: [string, unknown[]][] = [];
  const writes: [string, string, string][] = [];
  let opened = '';
  loadServer('cloud', {
    env: { USER_DATA_PATH: '/private' },
    getFileSystemManager: () => ({
      accessSync() {},
      readdirSync: () => [],
      writeFileSync: (path: string, data: string, encoding: string) => writes.push([path, data, encoding]),
      statSync: () => ({ size: 1 }),
    }),
    openDocument: ({ filePath, success }) => { opened = filePath; success(); },
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        actions.push([data.action, data.args]);
        const results = {
          'auth.mpSession': { ...sessionData(), permissions: ['sample:export:xlsx'] },
          'excel.ledgerOptions': {
            categories: [{ id: 'drinkware', name: '杯壶' }], shelves: [], owners: [], blind: true,
          },
          'excel.ledgerPreview': {
            total: 1, limit: 5000, preview: [{ code: 'A001', name: '试验样品', status: 'stored' }],
            revision: 7, previewToken: 'sample-preview-token',
          },
          'excel.ledgerWorkbook': {
            fileName: '样品台账_20261212101010.xlsx', count: 1, bytes: 1, base64: 'eA==', revision: 7,
          },
        };
        return { result: { ok: true, data: results[data.action] || { rows: [] } } };
      },
    },
  });
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const pagePath = require.resolve('../apps/miniprogram/pages/sample-export/index.ts');
  delete require.cache[apiPath];
  delete require.cache[pagePath];
  let page;
  Object.assign(globalThis, { Page: data => {
    page = { ...data, data: structuredClone(data.data), setData(patch) { Object.assign(this.data, patch); } };
  } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'Page');
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [apiPath, pagePath, configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  require(pagePath);
  page.onLoad({ id: 'sample-1' });
  await page.onShow();
  assert.equal(page.data.allowed, true);
  assert.equal(page.data.ledgerAllowed, true);
  assert.deepEqual(page.data.categories, [{ id: '', name: '全部分类' }, { id: 'drinkware', name: '杯壶' }]);
  assert.deepEqual(page.data.fields.map(field => field.id), ['name', 'code']);
  assert.deepEqual(actions.find(([action]) => action === 'excel.ledgerOptions')?.[1], [{}]);
  await page.previewRows();
  await page.download();
  assert.match(opened, /\/senche-sample-exports\/.+\/样品台账_20261212101010_export-.+\.xlsx$/);
  assert.deepEqual(writes, [[opened, 'eA==', 'base64']]);
  const [previewArgs, workbookArgs] = actions
    .filter(([action]) => ['excel.ledgerPreview', 'excel.ledgerWorkbook'].includes(action))
    .map(([, args]) => args);
  assert.deepEqual(previewArgs, [{ query: {
    scope: 'single', sampleId: 'sample-1', categoryId: '', statuses: [], ownerIds: [], shelfIds: [],
    from: '', until: '', mode: 'text', field: 'name', search: '',
  } }]);
  assert.deepEqual(workbookArgs, [{ ...(previewArgs[0] as object), previewToken: 'sample-preview-token' }]);

  page.scope({ currentTarget: { dataset: { value: 'filtered' } } });
  page.category({ detail: { value: '1' } });
  page.multiple({ currentTarget: { dataset: { key: 'statuses' } }, detail: { value: ['stored'] } });
  page.date({ currentTarget: { dataset: { key: 'from' } }, detail: { value: '2026-12-01' } });
  page.search({ detail: { value: '杯' } });
  assert.equal(page.data.preview, null);
  await page.previewRows();
  assert.deepEqual(actions.at(-1), ['excel.ledgerPreview', [{ query: {
    scope: 'filtered', sampleId: '', categoryId: 'drinkware', statuses: ['stored'], ownerIds: [], shelfIds: [],
    from: '2026-12-01', until: '', mode: 'text', field: 'name', search: '杯',
  } }]]);
});

test('Mini sends one cloud request per call without a release probe or SHA', async t => {
  const requests: unknown[] = [];
  const server = loadServer('cloud', {
    cloud: { callFunction: async (request: unknown) => {
      requests.push(request);
      if (requests.length === 1) throw new Error('network interrupted');
      if (requests.length === 2) return { result: { ok: false, status: 403, code: 'FORBIDDEN', message: '权限不足' } };
      return { result: { ok: true, data: { rows: [] } } };
    } },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });

  await assert.rejects(server.callAction('samples.list', [{}]), { code: 'UNAVAILABLE' });
  assert.equal(requests.length, 1);
  await assert.rejects(server.callAction('samples.list', [{}]), { code: 'FORBIDDEN', status: 403, message: '权限不足' });
  assert.equal(requests.length, 2);
  assert.deepEqual(await server.callAction('samples.list', [{}]), { rows: [] });
  assert.deepEqual(requests, Array.from({ length: 3 }, () => ({
    name: manifest.functionName,
    config: { env: manifest.envId },
    data: { action: 'samples.list', args: [{}] },
  })));
});

test('mini preserves business messages and attaches trace IDs to server failures', async () => {
  let status = 422;
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async () => ({
        requestID: 'platform-id',
        result: status === 422
          ? { ok: false, code: 'FIELD_REQUIRED', message: '请填写目的仓地址', status, traceId: 'trace-1' }
          : { ok: false, code: 'UNAVAILABLE', message: '服务不可用', status },
      }),
    },
  });
  await assert.rejects(server.call("workflow/execute", { method: "POST", auth: false, body: {} }), {
    message: '请填写目的仓地址', code: 'FIELD_REQUIRED', status: 422, traceId: 'trace-1',
  });
  status = 503;
  await assert.rejects(server.call("workflow/execute", { method: "POST", auth: false, body: {} }), {
    message: '服务不可用（排查编号 platform-id）', code: 'UNAVAILABLE', status: 503, traceId: 'platform-id',
  });
});

test('batch forms use independent inbound commands and recover signed evidence URLs on read', async t => {
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  delete require.cache[apiPath];
  const writes: unknown[] = [];
  const file = 'cloud://unit-test/material/uuid';
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        const reply = (body: unknown) => ({ result: { ok: true, data: body } });
        switch (data.action) {
          case 'auth.mpSession': return reply(sessionData());
          case 'samples.detail': return reply({ id: 's', receiptForm: { id: 'r' }, inspectionForm: { id: 'i' } });
          case 'inbound.batches': return reply({
            rows: [{ id: 'b', state: 'confirmed', quantity: 1, evidenceFiles: [file] }],
            photoUrls: { [file]: 'https://signed.example/uuid' },
          });
          default:
            writes.push({ action: data.action, body: JSON.parse(JSON.stringify(data.args[0])) });
            return reply({ id: 'b', version: 1 });
        }
      },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [apiPath, configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  const api = require(apiPath);
  const receipt = { formVersionId: 'r', formValues: { weight: 0 }, evidenceFiles: [file] };
  const inspection = { formVersionId: 'i', formValues: { color: ['深'] } };
  await api.registerReceipts([{ id: 's', quantity: 1, ...receipt }], 'register');
  await api.inspectReceipt('b', 1, 'passed', '', inspection);
  assert.deepEqual(writes, [
    { action: 'inbound.receipts', body: { sampleId: 's', quantity: 1, state: 'pending', ...receipt } },
    { action: 'inbound.inspect', body: { receiptBatchId: 'b', version: 1, outcome: 'passed', ...inspection } },
  ]);
  const detail = await api.getSample('s');
  assert.equal(detail.documentUrls[file], 'https://signed.example/uuid');
  assert.equal(detail.sample.receiptForm.id, 'r');
  assert.equal(detail.sample.inspectionForm.id, 'i');
});

test('my tasks and workbook templates use the three explicit mini cloud actions', async t => {
  const seen: unknown[] = [];
  loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        seen.push([data.action, data.args]);
        return { result: { ok: true, data: { rows: [], hasMore: false } } };
      },
    },
  });
  const warehousePath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  delete require.cache[warehousePath];
  const api = require(warehousePath);
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath, warehousePath]) delete require.cache[path];
  });
  const cases = [
    ['workflow.listTasks', { page: 1, pageSize: 25, bucket: 'approve' }],
    ['excel.listTemplates', { page: 1, pageSize: 100 }],
    ['excel.exportTemplate', { templateId: 'buyer_initial_list', sampleIds: [] }],
  ];
  for (const [action, query] of cases) await api.flowRequest(action, query);
  await assert.rejects(api.flowRequest('excel.books.toggle', {}), { code: 'ACTION_UNKNOWN' });
  assert.deepEqual(
    seen,
    cases.map(([action, query]) => [action, [query]]),
  );
});

test('workflow reads reject old sessions after a different request loses access', async t => {
  const routes: string[] = [];
  const late = Promise.withResolvers();
  const sent = Promise.withResolvers<void>();
  const server = loadServer('cloud', {
    cloud: {
      callFunction: async ({ data }: { data: { action: string } }) => {
        if (data.action === 'auth.mpSession') return { result: { ok: true, data: sessionData() } };
        if (data.action === 'workflow.listTasks') {
          sent.resolve();
          return late.promise;
        }
        return { result: { ok: false, status: 401, code: 'SESSION_REVOKED' } };
      },
    },
    reLaunch: ({ url }: { url: string }) => routes.push(url),
  });
  Object.assign(globalThis, { getCurrentPages: () => [{ route: 'pages/my-tasks/index' }] });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  const pending = server.callAction('workflow.listTasks', [{}]);
  await sent.promise;
  await assert.rejects(server.callAction('excel.listTemplates', [{}]), { code: 'SESSION_REVOKED' });
  assert.equal(server.sessionReady(), false);
  late.resolve({ result: { ok: true, data: { rows: [{ id: 'prior' }] } } });
  await assert.rejects(pending, { code: 'SESSION_REVOKED' });
  assert.deepEqual(routes, ['/pages/auth-gate/index']);
});

test('lookup cache is scoped, canonical, expires and never caches mutable reads or errors', async t => {
  const calls: string[] = [];
  let actor = 'first';
  let denied = false;
  let permissions = ['sample:list:view'];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const server = loadServer('cloud', { cloud: {
    callFunction: async ({ data }: { data: { action: string } }) => {
      if (data.action === 'auth.mpSession')
        return { result: { ok: true, data: { ...sessionData(), user: { id: actor }, permissions } } };
      calls.push(data.action);
      return { result: denied ? { ok: false, code: 'FORBIDDEN', status: 403 } : { ok: true, data: { rows: [] } } };
    },
  } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    for (const path of [configPath, cloudbasePath, serverPath]) delete require.cache[path];
  });
  await server.startSession();
  const lookup = (q = 'tea') => server.callAction('master.categories.lookup', [{ q, page: 1 }]);
  await Promise.all([lookup(), server.callAction('master.categories.lookup', [{ page: 1, q: 'tea' }])]);
  await lookup();
  assert.equal(calls.length, 1);
  await lookup('other');
  now += 31000;
  await lookup();
  assert.equal(calls.length, 3);
  await server.callAction('samples.update', [{}, 'edit-1']);
  await lookup();
  assert.equal(calls.length, 5);
  actor = 'second';
  await server.startSession();
  await lookup();
  permissions = [];
  await server.startSession();
  await lookup();
  assert.equal(calls.length, 7);
  denied = true;
  await assert.rejects(lookup('fail'), { code: 'FORBIDDEN' });
  denied = false;
  await lookup('fail');
  assert.equal(calls.length, 9);
  const detail = () => server.callAction('samples.detail', [{ id: 'sample' }]);
  await Promise.all([detail(), detail()]);
  await detail();
  assert.equal(calls.length, 11);

  const counts = (fresh = false) => server.callAction('workbench.profile.get', [{}], { fresh });
  const countReads = () => calls.filter(action => action === 'workbench.profile.get').length;
  await Promise.all([counts(), counts()]);
  await counts();
  assert.equal(countReads(), 1);
  await counts(true);
  assert.equal(countReads(), 2);
  await server.callAction('samples.update', [{}, 'edit-2']);
  await counts();
  assert.equal(countReads(), 3);
  now += 31000;
  await counts();
  assert.equal(countReads(), 4);
  actor = 'third';
  await server.startSession();
  await counts();
  assert.equal(countReads(), 5);
});
