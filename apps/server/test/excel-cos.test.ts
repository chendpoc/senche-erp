import assert from 'node:assert/strict';
import test from 'node:test';
import COS from 'cos-nodejs-sdk-v5';
import { ExcelService } from '../src/excel.service.js';
import type { Runtime } from '../src/runtime.js';
import type { StageTwoService } from '../src/stage-two.service.js';

const environment = {
  SENCHE_ATTACHMENT_BUCKET: 'fixture-1250000000',
  SENCHE_ATTACHMENT_REGION: 'ap-shanghai',
  TENCENTCLOUD_SECRETID: 'fixture',
  TENCENTCLOUD_SECRETKEY: 'fixture',
  TENCENTCLOUD_SESSIONTOKEN: 'fixture',
};

test('Excel receipt writes reject bucket versioning and only reuse FileAlreadyExists', async () => {
  Object.assign(process.env, environment);
  const prototype = COS.prototype as unknown as Record<string, unknown>;
  const originalPut = prototype.putObject;
  const originalVersioning = prototype.getBucketVersioning;
  const writes: { Headers?: Record<string, string> }[] = [];
  let failure: { statusCode: number; code: string } | undefined;
  let enabled = false;
  prototype.getBucketVersioning = (
    _params: unknown,
    callback: (error: unknown, result: unknown) => void,
  ) => callback(null, { VersioningConfiguration: { Status: enabled ? 'Enabled' : 'Suspended' } });
  prototype.putObject = (
    params: { Headers?: Record<string, string> },
    callback: (error: unknown) => void,
  ) => {
    writes.push(params);
    callback(failure);
  };
  const service = new ExcelService({ workspace: 'local' } as Runtime, {} as StageTwoService);
  const store = (
    service as unknown as { store(purpose: string, bytes: Buffer, id: string): Promise<string> }
  ).store.bind(service);
  try {
    failure = { statusCode: 409, code: 'FileAlreadyExists' };
    assert.match(
      await store('receipts', Buffer.from('receipt'), 'job'),
      /^excel\/[a-f0-9]{16}\/receipts\/job\.xlsx$/,
    );
    assert.equal(writes[0].Headers?.['x-cos-forbid-overwrite'], 'true');
    failure = { statusCode: 409, code: 'PathConflict' };
    await assert.rejects(store('receipts', Buffer.from('receipt'), 'job'), /Excel 文件保存失败/);
    enabled = true;
    await assert.rejects(store('receipts', Buffer.from('receipt'), 'job'), /不得启用版本控制/);
    assert.equal(writes.length, 2);
  } finally {
    prototype.putObject = originalPut;
    prototype.getBucketVersioning = originalVersioning;
    for (const key of Object.keys(environment)) delete process.env[key];
  }
});
