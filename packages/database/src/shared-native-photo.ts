import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { officeMime, reportAttachmentMime, uploadLimit } from '@senche/constants';
import { z } from 'zod';
import { documentFormat, imageFormat } from './image-format.ts';
import { nativeIdentityDigest, type NativeContext } from './native-auth.ts';
import { sharedNativeAuth } from './shared-native-auth.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';
import { writeFingerprint } from './stage-write.ts';

type PhotoStorage = {
  bucket: string;
  physicalBucket: string;
  secret: string;
  download: (fileId: string) => Promise<Buffer>;
  upload: (path: string, bytes: Buffer) => Promise<string>;
};

const uploadWindowMs = 15 * 60_000;
const stagedName = /^(\d{13})-([a-f0-9-]{36})-([a-f0-9]{64})\.upload$/;
const requestIdSchema = z.string().regex(/^[A-Za-z0-9-]{16,96}$/);
const sampleIdSchema = z.string().regex(/^[A-Za-z0-9_-]{0,160}$/);
const scopeSchema = z.object({ id: z.string(), memberId: z.string(), accountId: z.string() });
const reserveArgs = z.tuple([requestIdSchema, sampleIdSchema, scopeSchema]);
const finalizeArgs = z.tuple([requestIdSchema, sampleIdSchema, scopeSchema, z.string().max(512), z.string().max(255).optional()]);
const allocation = z.object({ id: z.string().min(1), status: z.enum(['pending', 'ready']), object_key: z.string().optional() });

export async function sharedNativePhoto(
  event: { action?: unknown; args?: unknown },
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  phoneSecret: string,
  storage: PhotoStorage,
  request: typeof fetch = fetch,
) {
  const reserve = event.action === 'reserveSamplePhoto';
  if (!reserve && event.action !== 'finalizeSamplePhoto') return failure('INVALID_ARGUMENT');
  const parsed = (reserve ? reserveArgs : finalizeArgs).safeParse(event.args);
  if (!parsed.success) return failure('INVALID_ARGUMENT');
  const [requestId, sampleId, scope, stagedId, documentName] = parsed.data;

  const { appId, openId } = ctx;
  if (!appId || !openId) return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  if (!storage.physicalBucket || !storage.bucket || !storage.secret || !phoneSecret) return failure('UNAVAILABLE');
  const session = await sharedNativeAuth('auth.mpSession', [], ctx, workspace, apiKey, request);
  if (!session.ok) return session;
  const actor = session.data.user.id;
  if (scope.id !== workspace || scope.memberId !== actor || scope.accountId !== actor)
    return failure('SESSION_REVOKED');

  const identity = nativeIdentityDigest(appId, openId);
  const directory = `photos/${workspace}/incoming/${openId}/${sampleId ? 'sample-' + sampleId : 'new'}/`;
  const filePrefix = `cloud://${targetEnvironment}.${storage.physicalBucket}/${storage.bucket}/`;
  const sign = (expiry: string, nonce: string) => createHmac('sha256', storage.secret)
    .update(JSON.stringify(['native-photo-v1', filePrefix, workspace, actor, identity, sampleId, requestId, expiry, nonce]))
    .digest();
  const send = (operation: string, payload: Record<string, unknown>, key?: string) => sharedRpc('senche_native_material_v1', {
    workspace,
    app_id: appId,
    identity_hash: identity,
    operation,
    input: { ...payload, expectedActor: actor },
    request_key: key ?? null,
    fingerprint: key === undefined ? null : writeFingerprint(payload, phoneSecret),
  }, apiKey, request);

  const access = await send('uploads.photoContext', { sample_id: sampleId || null });
  if (!access.ok) return access;
  if (reserve) {
    const expiry = String(Date.now() + uploadWindowMs);
    const nonce = randomUUID();
    const path = `${directory}${expiry}-${nonce}-${sign(expiry, nonce).toString('hex')}.upload`;
    return { ok: true as const, data: { cloudPath: `${storage.bucket}/${path}`, fileId: filePrefix + path } };
  }

  const stagedPrefix = filePrefix + directory;
  const match = stagedId && stagedId.startsWith(stagedPrefix) && stagedName.exec(stagedId.slice(stagedPrefix.length));
  if (!stagedId || !match || Number(match[1]) < Date.now() || !timingSafeEqual(sign(match[1], match[2]), Buffer.from(match[3], 'hex')))
    return { ...failure('FORBIDDEN'), message: '照片上传凭据无效或已过期，请重新选取' };

  let stage = 'download';
  try {
    const bytes = await storage.download(stagedId);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > (documentName ? 10485760 : uploadLimit.samplePhotoBytes))
      return { ...failure('INVALID_ARGUMENT'), message: '文件无效或超出大小限制' };
    let mime: string;
    if (documentName) {
      const extension = documentName.split('.').pop()?.toLowerCase() as keyof typeof reportAttachmentMime;
      const format = imageFormat(bytes);
      const office = format ? undefined : documentFormat(bytes);
      const detected = format === 'jpg' ? 'image/jpeg' : format ? `image/${format}` : office ? officeMime[office] : undefined;
      if (!detected || reportAttachmentMime[extension] !== detected)
        return { ...failure('INVALID_ARGUMENT'), message: '文件内容与附件格式不匹配' };
      mime = detected;
    } else {
      const format = imageFormat(bytes);
      if (format !== 'jpg' && format !== 'png')
        return { ...failure('INVALID_ARGUMENT'), message: '请选择 JPG 或 PNG 照片' };
      mime = format === 'jpg' ? 'image/jpeg' : 'image/png';
    }

    const contentDigest = createHash('sha256').update(bytes).digest('hex');
    const attemptKey = 'photo-' + createHash('sha256').update(JSON.stringify([requestId, sampleId, contentDigest])).digest('hex');
    stage = 'allocate';
    const allocated = await send('uploads.allocate', {
      mime, bytes: bytes.length, ...(documentName ? { original_name: documentName } : {}),
      sample_id: sampleId || null, content_digest: contentDigest,
    }, attemptKey);
    if (!allocated.ok) return allocated;
    const attempt = allocation.safeParse(allocated.body);
    if (!attempt.success || !attempt.data.object_key) return failure('UNAVAILABLE');
    const { id, status, object_key: objectKey } = attempt.data;
    if (status === 'ready') return { ok: true as const, data: { fileId: objectKey } };

    stage = 'archive';
    const fileId = await storage.upload(`${storage.bucket}/${objectKey}`, bytes);
    if (fileId !== filePrefix + objectKey) return failure('UNAVAILABLE');
    stage = 'complete';
    const completion = { object_key: objectKey, file_id: fileId };
    let completed = await send('uploads.complete', completion, id);
    if (!completed.ok && completed.status >= 500) completed = await send('uploads.complete', completion, id);
    if (!completed.ok) return completed;
    return { ok: true as const, data: { fileId } };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? String(error.code) : '';
    console.error('sample.storage.failure', stage, /^[A-Z0-9_-]{1,40}$/.test(code) ? code : 'UNKNOWN');
    return { ...failure('UNAVAILABLE'), message: stage === 'download' ? '暂存文件读取失败，请重试' : '文件归档失败，请重试' };
  }
}
