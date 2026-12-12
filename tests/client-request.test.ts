import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { test } from 'node:test';

const require = createRequire(import.meta.url);

test('mini writes share pending work and keep one operation id across unknown-result retries', async (t) => {
  const configPath = require.resolve('../apps/miniprogram/config/cloudbase.js');
  const serverPath = require.resolve('../apps/miniprogram/services/server-api.ts');
  const original = new Map([configPath, serverPath].map(path => [path, require.cache[path]]));
  require.cache[configPath] = { exports: {
    envId: 'combined-pony-d8g6eu28363d20b29', functionName: 'sencheWarehouse', sourceSha: 'test-sha',
  } } as NodeModule;
  delete require.cache[serverPath];
  const writes: { args: unknown[] }[] = [];
  const previews: unknown[][] = [];
  let failNext = false;
  let failDefinitively = false;
  let userId = 'u';
  Object.assign(globalThis, {
    getCurrentPages: () => [],
    wx: {
      reLaunch: () => {},
      cloud: { callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        if (data.action === 'auth.mpSession')
          return { result: { ok: true, data: { user: { id: userId, name: 'User' }, permissions: [], menus: [], roleIds: [] } } };
        if (data.action === 'excel.previewImport') {
          previews.push(data.args);
          return { result: { ok: true, data: { jobId: 'preview-1' } } };
        }
        if (data.action !== 'samples.create') throw new Error('unexpected ' + data.action);
        writes.push({ args: data.args });
        await new Promise(resolve => setTimeout(resolve, 5));
        if (failDefinitively) return { result: { ok: false, code: 'FORBIDDEN', status: 403 } };
        if (failNext) return { result: { ok: false, code: 'UNAVAILABLE', status: 503, message: 'unknown' } };
        return { result: { ok: true, data: { id: 'sample-1' } } };
      } },
    },
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'wx');
    Reflect.deleteProperty(globalThis, 'getCurrentPages');
    for (const [path, module] of original) {
      if (module) require.cache[path] = module;
      else delete require.cache[path];
    }
  });
  const server = require(serverPath);
  await server.startSession();
  const first = await Promise.all([
    server.call('samples', { method: 'POST', body: { name: 'one' } }),
    server.call('samples', { method: 'POST', body: { name: 'one' } }),
  ]);
  assert.equal(writes.length, 1);
  assert.equal(first[0].id, 'sample-1');

  failNext = true;
  await assert.rejects(server.call('samples', { method: 'POST', body: { name: 'two' } }));
  failNext = false;
  await server.call('samples', { method: 'POST', body: { name: 'two' } });
  assert.equal(writes.length, 3);
  assert.equal(writes[1].args[1], writes[2].args[1]);
  await server.call('samples', { method: 'POST', body: { name: 'changed' } });
  assert.notEqual(writes[2].args[1], writes[3].args[1]);

  const intent = { method: 'POST', body: { name: 'fixed' } };
  failDefinitively = true;
  await assert.rejects(server.call('samples', intent));
  failDefinitively = false;
  failNext = true;
  await assert.rejects(server.call('samples', intent));
  assert.notEqual(writes[4].args[1], writes[5].args[1]);
  server.clearSession();
  userId = 'another-user';
  failNext = false;
  await server.call('samples', intent);
  assert.notEqual(writes[5].args[1], writes[6].args[1]);

  const workbook = { contentBase64: 'Zml4dHVyZQ==' };
  const upload = { method: 'POST', body: workbook };
  await assert.rejects(server.call('excel/preview', upload), { code: 'INVALID_IDEMPOTENCY_KEY' });
  await assert.rejects(server.call('excel/preview?source=fixture', upload), { code: 'INVALID_IDEMPOTENCY_KEY' });
  assert.equal(previews.length, 0);
  await server.call('excel/preview', { ...upload, key: 'excel-intent' });
  assert.deepEqual(previews, [[workbook, 'excel-intent']]);

});

test('Web write keys survive uncertain outcomes and are scoped to the session', async (t) => {
  const keys: string[] = [];
  let status = 200;
  const server = createServer((req, res) => {
    keys.push(String(req.headers['x-idempotency-key']));
    req.resume();
    setTimeout(() => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(status === 200 ? { ok: true, data: 'saved' } : { ok: false, code: 'TEST_ERROR' }));
    }, 10);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  Object.assign(globalThis, { window: { location: { origin: 'http://127.0.0.1:' + address.port } } });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    server.closeAllConnections();
    server.close();
  });
  const { request, clearRequestSession } = await import('../apps/web/src/admin/request.ts');
  const call = (data: unknown, signal?: AbortSignal) => request('/samples', { method: 'POST', data, signal });

  await Promise.all([call({ value: 1 }), call({ value: 1 })]);
  assert.equal(keys.length, 1);

  status = 503;
  await assert.rejects(call({ value: 2 }));
  status = 403;
  await assert.rejects(call({ value: 2 }));
  assert.equal(keys[1], keys[2]);
  status = 200;
  await call({ value: 2 });
  assert.notEqual(keys[2], keys[3]);

  status = 503;
  await assert.rejects(call({ value: 3 }));
  const abort = new AbortController();
  const oldRequest = call({ value: 3 }, abort.signal);
  abort.abort();
  await assert.rejects(oldRequest, { name: 'CanceledError' });
  status = 200;
  await call({ value: 3 });
  assert.notEqual(keys[4], keys[5]);

  status = 503;
  await assert.rejects(call({ value: 4 }));
  clearRequestSession();
  status = 200;
  await call({ value: 4 });
  assert.notEqual(keys[6], keys[7]);

  status = 503;
  await assert.rejects(request('/auth/password', { method: 'POST', data: { password: 'fixture-only' } }));
  await assert.rejects(request('/auth/password', { method: 'POST', data: { password: 'fixture-only' } }));
  assert.notEqual(keys[8], keys[9]);
});
