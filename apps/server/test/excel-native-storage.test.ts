import assert from 'node:assert/strict';
import test from 'node:test';
import cloudbase from '@cloudbase/node-sdk';
import { ExcelService } from '../src/excel.service.js';
import { createNativeStorage, type NativeStorage } from '../src/native-storage.js';
import type { Runtime } from '../src/runtime.js';
import type { AuthRequest } from '../src/auth.guard.js';
import { StageTwoService } from '../src/stage-two.service.js';

test('native storage initializes the SDK as a method before uploading', async (t) => {
  const init = t.mock.method(cloudbase, 'init', function (this: typeof cloudbase) {
    assert.equal(this, cloudbase);
    return {
      async getTempFileURL({ fileList: [{ fileID }] }: { fileList: { fileID: string }[] }) {
        return { fileList: [{ fileID, code: 'SUCCESS', tempFileURL: 'https://storage.invalid' }] };
      },
      async deleteFile({ fileList: [fileID] }: { fileList: string[] }) {
        return { fileList: [{ fileID, code: 'SUCCESS' }] };
      },
      async downloadFile({ fileID }: { fileID: string }) {
        assert.equal(fileID, 'cloud://isolated/senche-erp/incoming.xlsx');
        return { fileContent: Buffer.from('workbook') };
      },
      async uploadFile({ cloudPath, fileContent }: { cloudPath: string; fileContent: Buffer }) {
        assert.equal(fileContent.toString(), 'workbook');
        return { fileID: 'cloud://isolated/' + cloudPath };
      },
    } as ReturnType<typeof cloudbase.init>;
  });
  const storage = createNativeStorage({ shared: { apiKey: 'fixture-key' } });
  assert.equal(
    await storage.upload('incoming.xlsx', Buffer.from('workbook')),
    'cloud://isolated/senche-erp/incoming.xlsx',
  );
  assert.equal(
    (await storage.read!('cloud://isolated/senche-erp/incoming.xlsx')).toString(),
    'workbook',
  );
  const id = await storage.upload('excel/test.xlsx', Buffer.from('workbook'));
  assert.equal(id, 'cloud://isolated/senche-erp/excel/test.xlsx');
  assert.equal(await storage.temporaryUrl(id, 300), 'https://storage.invalid');
  await storage.remove(id);
  assert.equal(init.mock.callCount(), 1);
});

test('direct PostgreSQL runtime can read original workbooks from private CloudBase storage', async (t) => {
  const source = Buffer.from('original');
  const init = t.mock.method(
    cloudbase,
    'init',
    (config: NonNullable<Parameters<typeof cloudbase.init>[0]>) => {
      assert.equal(config.accessKey, 'fixture-storage-only');
      return {
        async downloadFile({ fileID }: { fileID: string }) {
          assert.equal(fileID, 'cloud://fixture/original');
          return { fileContent: source };
        },
      } as ReturnType<typeof cloudbase.init>;
    },
  );
  const storage = createNativeStorage({ storageApiKey: 'fixture-storage-only' });
  assert.deepEqual(await storage.read!('cloud://fixture/original'), source);
  assert.equal(init.mock.callCount(), 1);
});

test('Excel receipts use native cloud file ids and short-lived download urls', async () => {
  const uploads: { path: string; bytes: Buffer }[] = [];
  const downloads: { fileId: string; maxAge: number }[] = [];
  let fail = false;
  const storage: NativeStorage = {
    async upload(path, bytes) {
      if (fail) throw new Error('upload failed');
      uploads.push({ path, bytes });
      return 'cloud://isolated/' + path;
    },
    async temporaryUrl(fileId, maxAge) {
      downloads.push({ fileId, maxAge });
      return 'https://storage.invalid/signed';
    },
    async remove() {},
  };
  const service = new ExcelService(
    { workspace: 'local' } as Runtime,
    {} as StageTwoService,
    storage,
  );
  const store = (
    service as unknown as { store(purpose: string, bytes: Buffer, id: string): Promise<string> }
  ).store.bind(service);
  const url = (service as unknown as { url(fileId: string): Promise<string> }).url.bind(service);
  const fileId = await store('receipts', Buffer.from('receipt'), 'job');
  assert.match(fileId, /^cloud:\/\/isolated\/excel\/[a-f0-9]{16}\/receipts\/job\.xlsx$/);
  assert.equal(uploads[0].bytes.toString(), 'receipt');
  assert.equal(await url(fileId), 'https://storage.invalid/signed');
  assert.deepEqual(downloads, [{ fileId, maxAge: 300 }]);
  fail = true;
  await assert.rejects(store('receipts', Buffer.from('receipt'), 'job'), /upload failed/);
  assert.equal(uploads.length, 1);
});

test('Excel preview context is sent as a read even from the Web POST route', async () => {
  const captured: Record<string, unknown>[] = [];
  const service = new StageTwoService({
    workspace: 'local',
    phoneSecret: 'fixture-secret',
    shared: {
      apiKey: 'fixture-key',
      request: async (_url: RequestInfo | URL, options?: RequestInit) => {
        captured.push(JSON.parse(String(options?.body)));
        return Response.json({});
      },
    },
  } as Runtime);
  const req = {
    method: 'POST',
    auth: { accessToken: 'fixture-token', client: 'web' },
    get: () => 'excel-intent',
  } as unknown as AuthRequest;
  await service.run(req, 'excel.templateContext', { sampleIds: ['sample-1'] });
  await service.run(req, 'excel.previewImport', { jobId: 'fixture-job' });
  assert.equal(captured[0].request_key, null);
  assert.equal(captured[0].fingerprint, null);
  assert.equal(captured[1].request_key, 'excel-intent');
  assert.match(String(captured[1].fingerprint), /^[a-f0-9]{64}$/);
});
