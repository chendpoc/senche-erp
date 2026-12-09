import assert from 'node:assert/strict';
import test from 'node:test';
import { importRows } from '../cloudfunctions/sencheWarehouse/postgres/rbac-import.ts';

test('CSV imports preserve quoted fields, CRLF and single-column input', async () => {
  assert.deepEqual(await importRows('csv', 'phone,name\n"13800001234","张,三"\r\n'), [
    { row: 2, phone: '13800001234', name: '张,三' },
  ]);
  assert.deepEqual(await importRows('csv', 'phone\n13700001236'), [
    { row: 2, phone: '13700001236', name: null },
  ]);
  await assert.rejects(importRows('csv', 'phone,name\n"13800001234,未闭合'), {
    code: 'INVALID_ARGUMENT',
  });
});
