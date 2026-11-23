const assert = require('node:assert/strict');
const { test } = require('node:test');

test('CDPF-28 intentional business assertion', () => {
  assert.equal(1, 2, 'CDPF-28 validation fixture must fail');
});
