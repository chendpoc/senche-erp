import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { errorCode, uploadLimit, warehouseAction } from '../packages/constants/src/index.ts';
import { MAX_PHOTO_BYTES } from '../cloudfunctions/sencheWarehouse/storage/photo.ts';

const require = createRequire(import.meta.url);
const source = (file: string) => readFileSync(new URL('../' + file, import.meta.url), 'utf8');

test('native auth actions and error codes come from the shared contract', () => {
  assert.equal(warehouseAction.authMpSession, 'auth.mpSession');
  assert.equal(warehouseAction.authLogout, 'auth.logout');
  assert.equal(errorCode.authSetup, 'AUTH_SETUP');
  assert.equal(errorCode.invalidInput, 'INVALID_INPUT');
  const server = source('apps/miniprogram/services/server-api.ts');
  const bff = source('packages/database/src/bff.ts');
  for (const action of ['auth.exchange', 'auth.exchangeRefresh', 'auth.mpBindPhone']) {
    assert.equal(server.includes(`'${action}'`), false, `server-api ${action}`);
    assert.equal(bff.includes(`'${action}'`), false, `bff ${action}`);
  }
  assert.equal(server.includes('wx.request'), false);
  assert.equal(server.includes('access_token'), false);
  assert.equal(server.includes('refresh_token'), false);
});

test('sample photo limit is shared and the client has no preprocessing or base64 fallback', () => {
  assert.equal(MAX_PHOTO_BYTES, uploadLimit.samplePhotoBytes);
  assert.equal(uploadLimit.samplePhotoBytes, 5_000_000);
  assert.equal('legacySamplePhotoBytes' in uploadLimit, false);
  assert.equal(existsSync(new URL('../apps/miniprogram/services/sample-photo.ts', import.meta.url)), false);
  assert.equal(source('apps/miniprogram/services/warehouse-api.js').includes('preparePhoto'), false);
  assert.equal(source('apps/miniprogram/services/server-api.ts').includes("callAction('uploadImage'"), false);
  assert.equal(source('cloudfunctions/sencheWarehouse/storage/photo.ts').includes('5_000_000'), false);
  const miniActions = require('../apps/miniprogram/miniprogram_npm/@senche/constants/actions.js');
  const miniErrors = require('../apps/miniprogram/miniprogram_npm/@senche/constants/error-codes.js');
  const miniUpload = require('../apps/miniprogram/miniprogram_npm/@senche/constants/upload.js');
  assert.equal(miniActions.warehouseAction.authMpSession, warehouseAction.authMpSession);
  assert.equal(miniActions.warehouseAction.authLogout, warehouseAction.authLogout);
  assert.equal(miniActions.warehouseAction.authLogout, warehouseAction.authLogout);
  assert.equal(miniErrors.errorCode.phoneAuth, errorCode.phoneAuth);
  assert.deepEqual(miniUpload.uploadLimit, uploadLimit);
});
