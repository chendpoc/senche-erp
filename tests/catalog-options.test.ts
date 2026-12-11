import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { catalogOptions } = require('../apps/miniprogram/services/page-utils.js');

test('catalog options normalize null root parent ids for category pickers', () => {
  const nodes = catalogOptions({
    categoryNodes: [
      { id: 'root', parentId: null, name: '家居生活', path: ['家居生活'] },
      { id: 'child', parentId: 'root', name: '杯壶器皿', path: ['家居生活', '杯壶器皿'] },
      { id: 'root-undefined', name: '食品饮料', path: ['食品饮料'] },
    ],
  });
  assert.equal(nodes.length, 3);
  assert.equal(nodes[0].parentId, '');
  assert.equal(nodes[1].parentId, 'root');
  assert.equal(nodes[2].parentId, '');
  assert.equal(nodes[0].label, '家居生活');
  assert.equal(nodes[1].label, '家居生活 / 杯壶器皿');
});
