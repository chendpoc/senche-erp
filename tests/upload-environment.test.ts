import assert from 'node:assert/strict';
import test from 'node:test';
import { uploadEnvironment } from '../apps/server/config/env.ts';

const environment = {
  SENCHE_ATTACHMENT_BUCKET: 'fixture-1250000000',
  SENCHE_ATTACHMENT_REGION: 'ap-shanghai',
  TENCENTCLOUD_SECRETID: 'fixture',
  TENCENTCLOUD_SECRETKEY: 'fixture',
};

test('COS configuration accepts permanent credentials without a session token', () => {
  assert.equal(uploadEnvironment(environment).success, true);
  assert.equal(uploadEnvironment({ ...environment, TENCENTCLOUD_SESSIONTOKEN: 'temporary' }).success, true);
});
