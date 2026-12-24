import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import * as constants from '../packages/constants/src/dossier.ts';
import * as utils from '../packages/utils/src/dossier.ts';

const require = createRequire(import.meta.url);
const mini = require('../apps/miniprogram/miniprogram_npm/@senche/constants/dossier.js');
const miniUtils = require('../apps/miniprogram/miniprogram_npm/@senche/utils/dossier.js');

test('dossier labels and option order agree across clients', () => {
  assert.deepEqual(mini, { ...constants });
  assert.deepEqual(Object.keys(constants.groups), [
    'basic', 'qualification', 'pricing', 'quality', 'factory', 'product', 'logistics', 'order',
  ]);
  assert.deepEqual(constants.decisions, ['定品', '留样', '淘汰']);
  assert.deepEqual(constants.verdicts, ['通过', '不通过']);
});

for (const [client, api] of [['web', utils], ['mini', miniUtils]] as const) {
  test(client + ' uses draft conditions and submits only the three version fields', () => {
    const fields = [{ group: 'basic' }, { group: 'pricing' },
      { group: 'pricing', when: 'food', equals: 'yes' }];
    assert.deepEqual(api.dossierFields(fields, 'pricing', {}), [fields[1]]);
    assert.deepEqual(api.dossierFields(fields, 'pricing', { food: 'yes' }), fields.slice(1));
    const row = { id: 's1', version: 2, revision: 7, template: 3, admin: true };
    assert.deepEqual(api.dossierVersion(row), { version: 2, revision: 7, template: 3 });
  });
  test(client + ' saves visible changes only and clears removed values explicitly', () => {
    const fields = ['same', 'removed', 'price'].map(key => ({ key }));
    assert.deepEqual(api.dossierChanges(fields, { same: 'a', hidden: 'x', price: '0' },
      { same: 'a', removed: 'b' }), { removed: null, price: '0' });
  });
  test(client + ' shows rejoin only for retained samples outside a pending round', () => {
    const row = { decisions: { decision: '留样' }, round: 'a', done: false };
    assert.equal(api.showRejoin(row), false);
    assert.equal(api.showRejoin({ ...row, round: null }), true);
    assert.equal(api.showRejoin({ ...row, done: true }), true);
    assert.equal(api.showRejoin({ ...row, done: true, decisions: { decision: '定品' } }), false);
  });
  test(client + ' distinguishes missing reviews, zero prices and either BOM', () => {
    assert.equal(api.reviewSummary('qa', {}), '风险待填 · 资质待填');
    assert.equal(api.reviewSummary('qa', { supplier_risk_free: 'yes', credentials_complete: 'no' }), '无风险 · 资质不齐全');
    assert.equal(api.reviewSummary('bid', { buyer_quoted_price: '' }), '报价待填 · BOM 待上传');
    for (const key of ['buyer_bom_file', 'other_bom_file']) {
      assert.equal(api.reviewSummary('bid', { buyer_quoted_price: '0', [key]: 'file' }), '0 元 · BOM 已上传');
    }
  });
}
