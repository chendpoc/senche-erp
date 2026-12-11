import assert from 'node:assert/strict';
import test from 'node:test';
import { cloudInitOptions, runtimeFunctionName } from '../cloudfunctions/sencheWarehouse/config/env.ts';

const demo = { functionName: 'sencheWarehouseDemo' };

test('cloud SDK initialization pins the approved Shanghai region', () => {
  assert.deepEqual(cloudInitOptions('current-env', {}), { env: 'current-env', region: 'ap-shanghai' });
  assert.deepEqual(cloudInitOptions('current-env', {
    SENCHE_TENCENTCLOUD_SECRETID: 'fixture-id',
    SENCHE_TENCENTCLOUD_SECRETKEY: 'fixture-key',
    SENCHE_TENCENTCLOUD_SESSIONTOKEN: 'fixture-token',
  }), {
    env: 'current-env', region: 'ap-shanghai',
    secretId: 'fixture-id', secretKey: 'fixture-key', sessionToken: 'fixture-token',
  });
});

test('runtime function identity prefers platform metadata and supports the fixed V2 demo package', () => {
  assert.equal(runtimeFunctionName({ SCF_FUNCTIONNAME: 'sencheWarehouseDemo' }, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({ FUNCTION_NAME: 'sencheWarehouseDemo' }, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({}, demo), 'sencheWarehouseDemo');
  assert.equal(runtimeFunctionName({}), undefined);
});
