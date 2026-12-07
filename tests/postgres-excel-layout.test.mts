import assert from 'node:assert/strict';
import test from 'node:test';
import {
  recomputeBom,
  structuredBomLayout,
} from '../cloudfunctions/sencheWarehouse/postgres/excel-layout.mts';

test('both sanitized workbook layouts give each side disjoint editable cells and immutable formulas', () => {
  for (const kind of ['food', 'nonfood'] as const) {
    const buyer = structuredBomLayout(kind, 'buyer'),
      pricing = structuredBomLayout(kind, 'pricing');
    const writable = new Set(buyer.cells.filter((c) => c.input).map((c) => c.address));
    assert.ok(writable.size > 70);
    assert.ok(pricing.cells.filter((c) => c.input).every((c) => !writable.has(c.address)));
    assert.ok([...buyer.cells, ...pricing.cells].every((c) => !c.formula || !c.editable));
    assert.ok(buyer.merges.length > 25);
    assert.ok(!/青州|多喜|水果高手|黄桃罐头|2026.11.15/.test(JSON.stringify(buyer)));
  }
});
test('food BOM recomputes exact decimal proportions, taxes and supply price independently on both sides', () => {
  const a = recomputeBom('food', 'buyer', {
    D9: 3,
    F9: 0.1,
    G9: 0.2,
    I50: 0.1,
    I63: 0.05,
    I66: 0.13,
    I67: 0.2,
  });
  assert.equal(a.cells.J9, 0.36);
  assert.equal(a.cells.J62, 0.46);
  assert.equal(a.cells.J66, 0.06279);
  assert.equal(a.price, 0.74579);
  assert.equal(a.manufacturingQuote,0.54579);
  assert.equal(
    recomputeBom('food', 'pricing', { K9: 3, M9: 0.1, N9: 0.2, N50: 0.1, N63: 0.05, N66: 0.13, N67: 0.2 })
      .price,
    a.price,
  );
  assert.equal(recomputeBom('food', 'pricing', {}).price, null);
  assert.throws(() => recomputeBom('food', 'pricing', { J69: 999 }), /TAMPERED/);
  assert.throws(() => recomputeBom('food', 'pricing', { D9: 999 }), /TAMPERED/);
});
test('nonfood per gram, overhead, margin, 13% VAT and cartons have mirrored pricing formulas', () => {
  const a = recomputeBom('nonfood', 'buyer', {
    F7: 100,
    G7: 0.2,
    H7: 10,
    F42: 1,
    H42: 0.4,
    J55: 0.2,
    J59: 10,
  });
  assert.equal(a.cells.J7, 1.2);
  assert.equal(a.cells.J54, 1.6);
  assert.equal(a.cells.J56, 2);
  assert.equal(a.price, 2.26);
  assert.equal(a.cells.J60, 22.6);
  const b = recomputeBom('nonfood', 'pricing', {
    M7: 100,
    N7: 0.2,
    O7: 10,
    M42: 1,
    O42: 0.4,
    Q55: 0.2,
    Q59: 10,
  });
  assert.equal(b.price, a.price);
  assert.equal(b.cells.Q60, a.cells.J60);
  assert.throws(() => recomputeBom('nonfood', 'buyer', { J55: 1 }), /MARGIN/);
});
