import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudInitOptions, runtimeFunctionName } from '../cloudfunctions/sencheWarehouse/config/env.ts';

test('cloud SDK initialization pins the approved Shanghai region', () => {
  assert.deepEqual(cloudInitOptions('current-env', {}), { env: 'current-env', region: 'ap-shanghai' });
  assert.deepEqual(cloudInitOptions('current-env'), { env: 'current-env', region: 'ap-shanghai' });
});

test('runtime function identity only accepts platform metadata', () => {
  assert.equal(runtimeFunctionName({ SCF_FUNCTIONNAME: 'sencheWarehouse' }), 'sencheWarehouse');
  assert.equal(runtimeFunctionName({ FUNCTION_NAME: 'sencheWarehouse' }), 'sencheWarehouse');
  assert.equal(runtimeFunctionName({}), undefined);
});
