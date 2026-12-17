import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
test('formal intake omits the optional supplier and later links exact master IDs', async () => {
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  const sent: Array<{ route: string; body: Record<string, unknown> }> = [];
  const server = {
    hasPerm: () => false,
    call: async (route: string, options: object) => {
      sent.push({ route, ...JSON.parse(JSON.stringify(options)) });
      return { id: 's1' };
    },
  };
  require.cache[path] = { id: path, filename: path, loaded: true, exports: server } as NodeModule;
  const api = require('../apps/miniprogram/services/warehouse-api.js');
  const fields = { name: '样品', quantity: 1, categoryId: 'c', description: '500 ml', images: ['p.jpg'], deliveryMode: 'onsite' };
  await api.saveSample(fields, '', 'new');
  assert.equal('supplierId' in sent[0].body, false);
  assert.equal(sent[0].body.categoryId, 'c');
  await api.saveSample({ ...fields, supplierId: 'v', categoryId: 'c', version: 1 }, 's1', 'edit');
  assert.equal(sent[1].route, 'samples/s1');
  assert.equal(sent[1].body.supplierId, 'v');
  assert.equal(sent[1].body.categoryId, 'c');
  assert.equal(sent[1].body.version, 1);
});
