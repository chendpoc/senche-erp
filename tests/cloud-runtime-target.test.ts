import assert from 'node:assert/strict';
import test from 'node:test';
import { runtimeFunctionName } from '../cloudfunctions/sencheWarehouse/config/env.ts';

const demo = { functionName: 'sencheWarehouseDemo' };

test('runtime function identity prefers platform metadata and supports the fixed V2 demo package', () => {
  assert.equal(runtimeFunctionName({ SCF_FUNCTIONNAME: 'sencheWarehouseDemo' }, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({ FUNCTION_NAME: 'sencheWarehouseDemo' }, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({}, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({}), undefined);
});
