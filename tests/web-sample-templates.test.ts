import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import detail from '../apps/web/src/admin/pages/sample-detail-template.ts';
import product from '../apps/web/src/admin/pages/sample-detail-product-template.ts';
import stock from '../apps/web/src/admin/pages/sample-detail-stock-template.ts';
import batches from '../apps/web/src/admin/pages/sample-detail-batches-template.ts';
import workflow from '../apps/web/src/admin/components/sample-workflow-form-template.ts';

const { compileTemplate } = createRequire(new URL('../apps/web/package.json', import.meta.url))('vue/compiler-sfc');

test('样品详情按产品资料、收样库存、批次顺序各装配一次', () => {
  let end = 0;
  for (const section of [product, stock, batches]) {
    const start = detail.indexOf(section);
    assert.ok(start >= end && section.trim().length > 0);
    assert.equal(detail.lastIndexOf(section), start);
    end = start + section.length;
  }
});

for (const [name, source] of Object.entries({ detail, workflow })) {
  test('Vue 编译样品模板 ' + name, () => {
    const { errors } = compileTemplate({ source, filename: name + '.ts', id: name });
    assert.deepEqual(errors, []);
  });
}
