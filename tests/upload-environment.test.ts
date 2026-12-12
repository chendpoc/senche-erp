import assert from 'node:assert/strict';
import test from 'node:test';
import { createNativeStorage } from '../apps/server/src/native-storage.ts';
import type { Runtime } from '../apps/server/src/runtime.ts';

test('native storage is lazy and allows an explicit runtime adapter', async () => {
  const runtime = {} as Runtime;
  const storage = createNativeStorage(runtime);
  await assert.rejects(storage.upload('material/test.txt', Buffer.from('x')), /原生附件存储尚未配置/);
  runtime.nativeStorage = {
    upload: async path => 'cloud://fixture/' + path,
    temporaryUrl: async () => 'https://fixture.invalid/file',
    remove: async () => undefined,
  };
  assert.equal(await storage.upload('material/test.txt', Buffer.from('x')), 'cloud://fixture/material/test.txt');
});
