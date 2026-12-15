import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('preparation detail submits the displayed design revision and reloads both versions for the same sample', async t => {
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const componentPath = require.resolve('../apps/miniprogram/components/sample-preparation/index.js');
  const sampleId = 'fixture-sample';
  const rows = [{ kind: 'design', revision: 1, content: '设计初稿', result: 'pending' }];
  const reads: string[] = [];
  const originalApi = require.cache[apiPath];
  const originalComponent = require.cache[componentPath];
  const originalRegister = Object.getOwnPropertyDescriptor(globalThis, 'Component');
  t.after(() => {
    if (originalApi) require.cache[apiPath] = originalApi;
    else delete require.cache[apiPath];
    if (originalComponent) require.cache[componentPath] = originalComponent;
    else delete require.cache[componentPath];
    if (originalRegister) Object.defineProperty(globalThis, 'Component', originalRegister);
    else Reflect.deleteProperty(globalThis, 'Component');
  });

  require.cache[apiPath] = { id: apiPath, loaded: true, exports: {
    async getPreparation(id: string) {
      reads.push(id);
      return { status: 'preparing', canEdit: true, forms: structuredClone(rows) };
    },
    async savePreparation(id: string, action: string, fields: { kind: string; revision: number; content: string }) {
      assert.equal(id, sampleId);
      assert.equal(action, 'submit');
      assert.deepEqual(fields, { kind: 'design', revision: 1, content: '设计改稿' });
      rows.push({ ...fields, revision: 2, result: 'pending' });
    },
  } } as NodeModule;
  let definition;
  Object.assign(globalThis, { Component(value) { definition = value; } });
  delete require.cache[componentPath];
  require(componentPath);
  const page = {
    active: true, properties: { sampleId }, data: { ...definition.data }, ...definition.methods,
    setData(values: object) { Object.assign(this.data, values); },
  };
  await page.load();
  page.choose({ detail: { value: '1' } });
  assert.equal(page.data.draft, '设计初稿');
  page.input({ detail: { value: '设计改稿' } });
  await page.save({ currentTarget: { dataset: { action: 'submit' } } });
  assert.deepEqual(reads, [sampleId, sampleId]);
  assert.equal(page.data.revision, 2);
  assert.deepEqual(page.data.history.map(row => row.content), ['设计改稿', '设计初稿']);
});
