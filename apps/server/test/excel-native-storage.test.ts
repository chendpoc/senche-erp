import assert from 'node:assert/strict';
import test from 'node:test';
import { ExcelService } from '../src/excel.service.js';
import type { NativeStorage } from '../src/native-storage.js';
import type { Runtime } from '../src/runtime.js';
import type { StageTwoService } from '../src/stage-two.service.js';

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
