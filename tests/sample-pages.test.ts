import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { samplePages } from '../apps/web/src/admin/sample-pages.ts';
import type { Sample } from '../apps/web/src/admin/model.ts';

const require = createRequire(import.meta.url);
const rows = Array.from({ length: 401 }, (_, i) => ({
  id: String(i), ownerId: 'owner', version: 1, receivedQuantity: 0,
})) as unknown as Sample[];

test('Web reads the complete authorized result and refuses overlapping pages', async () => {
  for (const count of [199, 200, 201, 401]) {
    const visible = rows.slice(0, count);
    const all = await samplePages(async (page, size) => ({
      rows: visible.slice((page - 1) * size, page * size),
    }));
    assert.deepEqual(all, visible);
  }
  await assert.rejects(samplePages(async () => ({ rows: rows.slice(0, 200) })), /刷新/);
});

test('mini reads active and archived pages, confirms each transfer and reports partial failure', async () => {
  const path = require.resolve('../apps/miniprogram/services/server-api.ts');
  const batches: number[] = [];
  let fail = false;
  const server = {
    roleIds: () => ['super_admin'], currentUser: () => ({ id: 'admin' }),
    hasPerm: (key: string) => key === 'sample:record:delete', permissions: () => [],
    call: async (route: string, options: {body: {samples: Sample[]}}) => {
      if (route === 'samples/reassign') {
        const chunk = options.body.samples;
        if (fail && chunk[0].id === '200') throw new Error('conflict');
        batches.push(chunk.length);
        return { ids: chunk.map(row => row.id) };
      }
      if (!route.startsWith('samples')) return { rows: [] };
      const page = Number(new URL(route, 'https://test.invalid').searchParams.get('page') || 1);
      const visible = route.includes('pool') ? rows.slice(0, 201) : rows;
      return { rows: visible.slice((page - 1) * 200, page * 200) };
    },
  };
  require.cache[path] = { id: path, filename: path, loaded: true, exports: server } as NodeModule;
  const api = require('../apps/miniprogram/services/warehouse-api.js');
  const state = await api.getSnapshot();
  assert.equal(state.samples.length, 401);
  assert.equal(state.archivedSamples.length, 201);
  assert.equal(state.receiptTotalsReady, true);
  assert.equal((await api.handoverUser('owner', 'next')).ids.length, 401);
  assert.deepEqual(batches, [200, 200, 1]);
  fail = true;
  await assert.rejects(api.handoverUser('owner', 'next'), /200\/401/);
});
