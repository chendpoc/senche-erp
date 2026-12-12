import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
  let failNext = false;
  Object.assign(globalThis, {
    getCurrentPages: () => [],
    wx: {
      reLaunch: () => {},
      cloud: { callFunction: async ({ data }: { data: { action: string; args: unknown[] } }) => {
        if (data.action === 'auth.mpSession')
          return { result: { ok: true, data: { user: { id: 'u', name: 'User' }, permissions: [], menus: [], roleIds: [] } } };
        if (data.action !== 'samples.create') throw new Error('unexpected ' + data.action);
        writes.push({ args: data.args });
        await new Promise(resolve => setTimeout(resolve, 5));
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
});
