import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { sharedNativePhoto } from '../packages/database/src/shared-native-photo.ts';
import { targetEnvironment } from '../packages/database/src/shared-rpc.ts';

const workspace = '65bfcd63b4754c74';
const actor = 'test-buyer';
const ctx = { client: 'miniprogram', appId: 'wx1234567890abcdef', openId: 'fixture-openid-1234567890' } as const;
const scope = { id: workspace, memberId: actor, accountId: actor };
const requestId = 'test-photo-request-01';
const sampleId = '12345678-c349-4e5c-8fa3-564812ded9d3';
const objectKey = `material/${workspace}/test-photo`;
const readyId = `cloud://${targetEnvironment}.physical/senche-erp/${objectKey}`;
const png = Buffer.from('89504e470d0a1a0a123456', 'hex');

type Rpc = { operation: string; input: Record<string, unknown>; request_key: string | null; fingerprint: string | null };
function fixture() {
  let ready = false;
  let photosAllowed = true;
  let loseCompletion = true;
  let bytes = png;
  const calls: Rpc[] = [];
  const storageCalls: string[] = [];
  const storage = {
    bucket: 'senche-erp', physicalBucket: 'physical', secret: 'fixture-photo-signature-key',
    download: async (fileId: string) => { storageCalls.push(fileId); return bytes; },
    upload: async (path: string, content: Buffer) => {
      assert.equal(path, `senche-erp/${objectKey}`);
      assert.deepEqual(content, bytes);
      storageCalls.push('saved');
      return readyId;
    },
  };
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/senche_native_auth_v1')) return Response.json({
      user: { id: actor, name: '测试账号', dept_id: null },
      identity: 'a'.repeat(64),
      access: [{ id: 'sample:record:update', name: '可修改', type: 'action', parent_id: null, client_scope: 'both', role_id: 'test' }],
    });
    assert.ok(String(url).endsWith('/senche_native_material_v1'));
    const rpc = JSON.parse(String(init?.body)) as Rpc;
    assert.equal(rpc.input.expectedActor, actor);
    calls.push(rpc);
    switch (rpc.operation) {
      case 'uploads.photoContext': return photosAllowed ? Response.json({}) : Response.json({ code: 'P0001', message: 'FORBIDDEN' }, { status: 400 });
      case 'uploads.allocate': return Response.json({ id: 'allocation-id', status: ready ? 'ready' : 'pending', object_key: ready ? readyId : objectKey });
      case 'uploads.complete':
        ready = true;
        if (loseCompletion) {
          loseCompletion = false;
          return Response.json({}, { status: 502 });
        }
        return Response.json({ id: 'allocation-id', object_key: readyId, status: 'ready' });
      default: throw new Error('Unexpected RPC');
    }
  };
  const call = (action: string, args: unknown[]) => sharedNativePhoto({ action, args }, ctx, workspace, 'test-key', 'test-phone-secret', storage, fetcher);
  return { call, calls, storageCalls, denyPhotos: () => { photosAllowed = false; }, useBytes: (value: Buffer) => { bytes = value; } };
}

test('native photo archives one ready asset after response loss and reselecting the same bytes', async () => {
  const { call, calls, storageCalls } = fixture();
  const first = await call('reserveSamplePhoto', [requestId, sampleId, scope]);
  assert.ok(first.ok && 'cloudPath' in first.data);
  assert.match(first.data.cloudPath, new RegExp(`^senche-erp/photos/${workspace}/incoming/${ctx.openId}/`));

  const result = await call('finalizeSamplePhoto', [requestId, sampleId, scope, first.data.fileId]);
  assert.deepEqual(result, { ok: true, data: { fileId: readyId } });
  const second = await call('reserveSamplePhoto', [requestId, sampleId, scope]);
  assert.ok(second.ok && 'cloudPath' in second.data);
  assert.notEqual(second.data.fileId, first.data.fileId);
  assert.deepEqual(await call('finalizeSamplePhoto', [requestId, sampleId, scope, second.data.fileId]), result);
  assert.equal(storageCalls.filter(item => item === 'saved').length, 1);

  const allocations = calls.filter(item => item.operation === 'uploads.allocate');
  assert.equal(allocations.length, 2);
  assert.match(allocations[0].request_key!, /^photo-[a-f0-9]{64}$/);
  assert.deepEqual(allocations[1], allocations[0]);
  assert.deepEqual(allocations[0].input, {
    expectedActor: actor, sample_id: sampleId, mime: 'image/png', bytes: png.length,
    content_digest: createHash('sha256').update(png).digest('hex'),
  });
  const completions = calls.filter(item => item.operation === 'uploads.complete');
  assert.equal(completions.length, 2);
  assert.equal(completions[0].request_key, 'allocation-id');
  assert.deepEqual(completions[1], completions[0]);
});

test('native photo rejects mismatched account or signed sample and checks permission before reading storage', async () => {
  const { call, storageCalls, denyPhotos } = fixture();
  const grant = await call('reserveSamplePhoto', [requestId, sampleId, scope]);
  assert.ok(grant.ok);
  const fileId = grant.data.fileId;
  for (const [sample, expected, code] of [
    ['other-sample', scope, 'FORBIDDEN'],
    [sampleId, { ...scope, accountId: 'another-account' }, 'SESSION_REVOKED'],
  ] as const) {
    const result = await call('finalizeSamplePhoto', [requestId, sample, expected, fileId]);
    assert.ok(!result.ok);
    assert.equal(result.code, code);
  }
  denyPhotos();
  const result = await call('finalizeSamplePhoto', [requestId, sampleId, scope, fileId]);
  assert.ok(!result.ok);
  assert.equal(result.code, 'FORBIDDEN');
  assert.deepEqual(storageCalls, []);
});

test('native photo rejects a non-image before allocating a business asset', async () => {
  const { call, calls, useBytes } = fixture();
  const grant = await call('reserveSamplePhoto', [requestId, '', scope]);
  assert.ok(grant.ok);
  useBytes(Buffer.from('%PDF-'));
  const result = await call('finalizeSamplePhoto', [requestId, '', scope, grant.data.fileId]);
  assert.ok(!result.ok);
  assert.equal(result.code, 'INVALID_ARGUMENT');
  assert.deepEqual(calls.map(item => item.operation), ['uploads.photoContext', 'uploads.photoContext']);
  assert.equal(calls[1].input.sample_id, null);
});

test('office uploads reject a renamed file before allocation', async () => {
  const { call, calls, useBytes } = fixture();
  const grant = await call('reserveSamplePhoto', [requestId, '', scope]);
  assert.ok(grant.ok);
  useBytes(Buffer.from('%PDF-1.7'));
  const result = await call('finalizeSamplePhoto', [requestId, '', scope, grant.data.fileId, 'fake.docx']);
  assert.ok(!result.ok);
  assert.equal(result.code, 'INVALID_ARGUMENT');
  assert.equal(calls.some(item => item.operation === 'uploads.allocate'), false);
});

test('image report files retain their image MIME and reject an incompatible file extension', async () => {
  const { call, calls } = fixture();
  const grant = await call('reserveSamplePhoto', [requestId, sampleId, scope]);
  assert.ok(grant.ok);
  const invalid = await call('finalizeSamplePhoto', [requestId, sampleId, scope, grant.data.fileId, '报告.pdf']);
  assert.equal(!invalid.ok && invalid.code, 'INVALID_ARGUMENT');
  const result = await call('finalizeSamplePhoto', [requestId, sampleId, scope, grant.data.fileId, '报告.png']);
  assert.ok(result.ok);
  const allocated = calls.find(item => item.operation === 'uploads.allocate');
  assert.equal(allocated?.input.mime, 'image/png');
  assert.equal(allocated?.input.original_name, '报告.png');
});
