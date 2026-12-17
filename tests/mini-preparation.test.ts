import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);

test('preparation detail submits the displayed design revision and reloads both versions for the same sample', async t => {
  const apiPath = require.resolve('../apps/miniprogram/services/warehouse-api.js');
  const componentPath = require.resolve('../apps/miniprogram/components/sample-preparation/index.ts');
  const sampleId = 'fixture-sample';
  const published = {kind:'design',formVersionId:'design/2',fields:[
    {field_key:'design_date',label:'设计日期',type:'date',permission:'editable'},
    {field_key:'weight',label:'包材重量',type:'decimal',permission:'editable'},
    {field_key:'private',label:'风控内部备注',type:'short_text',permission:'hidden'},
  ]};
  const rows: Array<Record<string,unknown>> = [{ kind: 'design', revision: 1, content: '设计初稿', result: 'pending' }];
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
      return { status: 'preparing', canEdit: true, definitions:[published],forms: structuredClone(rows) };
    },
    async savePreparation(id: string, action: string, fields: { kind: string; revision: number; formVersionId: string; values: Record<string,unknown> }) {
      assert.equal(id, sampleId);
      assert.equal(action, 'submit');
      assert.deepEqual(fields, { kind: 'design', revision: 1, formVersionId:'design/2', values:{design_date:'2026-12-18',weight:0} });
      rows.push({ ...fields, fields:published.fields, revision: 2, result: 'pending' });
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
  assert.equal(page.data.history[0].content, '设计初稿');
  assert.deepEqual(page.data.fields.map(f => f.field_key), ['design_date','weight']);
  page.input({ currentTarget:{dataset:{fieldIndex:0}}, detail:{value:'2026-12-18'} });
  page.input({ currentTarget:{dataset:{fieldIndex:1}}, detail:{value:'0'} });
  await page.save({ currentTarget: { dataset: { action: 'submit' } } });
  assert.deepEqual(reads, [sampleId, sampleId]);
  assert.equal(page.data.revision, 2);
  assert.deepEqual(page.data.history[0].viewFields.map(f => [f.label,f.display]), [['设计日期','2026-12-18'],['包材重量','0']]);
  assert.equal(page.data.history[1].content, '设计初稿');
});

test('only an actionable preparation shows the confirmation prompt, never a meeting decision', () => {
  const { preparationLabel } = require('../apps/miniprogram/miniprogram_npm/@senche/constants/sample-status.js');
  assert.equal(preparationLabel('unselected'), '待初筛');
  assert.equal(preparationLabel('preparing', false), '初筛通过 · 准备中');
  assert.equal(preparationLabel('preparing', true), '待确认上会');
  assert.equal(preparationLabel('ready'), '待上会');
  assert.equal(preparationLabel('reselect', true), '待重新初筛');
  assert.equal(preparationLabel('eliminated'), '选品淘汰');
});
