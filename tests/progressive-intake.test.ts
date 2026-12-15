import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
test('quick intake omits empty foreign keys and later links exact master IDs', async () => {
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
  const fields = { name: '样品', quantity: 1, deliveryMode: 'onsite', typeId: 'not-a-category' };
  await api.saveSample(fields, '', 'new');
  assert.equal('supplierId' in sent[0].body, false);
  assert.equal('categoryId' in sent[0].body, false);
  await api.saveSample({ ...fields, supplierId: 'v', categoryId: 'c', version: 1 }, 's1', 'edit');
  assert.equal(sent[1].route, 'samples/s1');
  assert.equal(sent[1].body.supplierId, 'v');
  assert.equal(sent[1].body.categoryId, 'c');
  assert.equal(sent[1].body.version, 1);
});
