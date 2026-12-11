import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createWarehouseApi, sheetName } from '../warehouse.js';
import { imageFormat } from '../storage/image-format.ts';
import { createPhotoUpload } from '../storage/photo.ts';
import { isSampleId, SAMPLE_ID } from './create-receipts.ts';
import { readScope } from './request-scope.ts';
import { APP_ID, WORKSPACE_ID, REQUEST_ID, memberKey } from './warehouse-target.ts';
import { PHOTO_RESERVE } from './request-policy.ts';

type Scope = NonNullable<ReturnType<typeof readScope>>;
type Sample = { id: string; images?: string[]; deleted?: boolean; ownerId?: string; submitterId?: string; handoverPending?: boolean };
type Document = { state: { samples: Sample[] } };
type Blocked = { code: string; message: string; ok: boolean };
type UploadOptions = {
  imageDirectory: string; filePrefix: string; phoneSecret: string; env: NodeJS.ProcessEnv;
  demoRelease?: { envId: string; functionName: string; collection: string; document: string };
  download: (fileId: string) => Promise<Buffer | null>; upload: (path: string, bytes: Buffer) => Promise<string>;
};
type UploadRequest = { initial: boolean; data: Document; scope: Scope;
  scopeMismatch: (input: unknown) => Blocked | null;
  newAttachmentDenied: (id: string) => Blocked | undefined };
function imagePath(openId: string, directory: string) {
  return directory + memberKey(openId) + '/';
}

export function checkImages(fields: { images?: unknown }, id: string, state: Document["state"], inImageScope: (id: string) => boolean, acceptsNew: (id: string) => boolean) {
  if (!fields || fields.images === undefined) return;
  const previous = state.samples.find((sample) => sample.id === id);
  const existing = (previous && previous.images) || [];
  if (!Array.isArray(fields.images) || fields.images.length > 9 || fields.images.some((file) =>
    typeof file !== 'string' || !inImageScope(file) || (!existing.includes(file) && !acceptsNew(file)))) {
    throw new Error('请重新上传有效的样品图片');
  }
}

export function createUploadActions({ imageDirectory, filePrefix, phoneSecret, env, demoRelease, download, upload }: UploadOptions) {
  if (!/^(?:[a-zA-Z0-9_-]+\/)+$/.test(imageDirectory)) throw new Error('Invalid warehouse image directory');
  const workspaceId = demoRelease
    ? memberKey(JSON.stringify([APP_ID, demoRelease.envId, demoRelease.functionName, demoRelease.collection, demoRelease.document])).slice(0, 16)
    : WORKSPACE_ID;
  // Reuse the dedicated demo secret with a separate key namespace; never fall back to a public key in the demo.
  const createEnv = demoRelease && !env.SENCHE_WAREHOUSE_SIGNING_KEY && phoneSecret
    ? { ...env, SENCHE_WAREHOUSE_SIGNING_KEY: createHmac('sha256', phoneSecret).update('senche-demo-create-review:' + workspaceId).digest('hex') }
    : env;
  const demoPrefix = demoRelease && `cloud://${demoRelease.envId}.`;
  const validStorage = !demoRelease || (
    typeof filePrefix === 'string' && filePrefix.startsWith(demoPrefix!) &&
    /^[a-z0-9-]+\/$/.test(filePrefix.slice(demoPrefix!.length))
  );
  // Resolve the storage signing key. A dedicated key wins; otherwise a purpose-bound key is derived from the
  // phone binding secret so direct upload works on deployments that never set the warehouse signing key.
  const storageKey = createEnv.SENCHE_WAREHOUSE_SIGNING_KEY ||
    (phoneSecret ? createHmac('sha256', phoneSecret).update('senche-photo-signing:' + workspaceId).digest('hex') : undefined);
  const photoUpload = validStorage && storageKey && createPhotoUpload({
    filePrefix, directory: imageDirectory, key: storageKey, download, upload,
  });
  const sheetKey = createEnv.SENCHE_WAREHOUSE_SIGNING_KEY || phoneSecret;
  const sheetTicket = (owner: string, ownerScope: string, fileId: string, name: string) => createHmac('sha256', sheetKey)
    .update(JSON.stringify(['sheet-v1', workspaceId, owner, ownerScope, fileId, name])).digest('hex');
  const directPhotoUpload = Boolean(photoUpload && typeof download === 'function' && typeof upload === 'function' &&
    env.SENCHE_DEMO_DIRECT_UPLOAD === '1');
  const inImageScope = (file: string) => {
    if (!demoRelease) return true;
    const root = filePrefix + imageDirectory;
    return typeof file === 'string' && file.startsWith(root) &&
      !file.startsWith(root + 'incoming/') &&
      /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\.[a-zA-Z0-9]+$/.test(file.slice(root.length));
  };
  async function stagePhoto(action: string, args: unknown[], { initial, data, scope, scopeMismatch, newAttachmentDenied }: UploadRequest) {
    if (!directPhotoUpload || initial) return { ok: false, code: 'SETUP', message: '演示仓库直传尚未启用' };
    const [requestId, sampleId, expected, stagedId] = args;
    if (typeof requestId !== 'string' || !REQUEST_ID.test(requestId) ||
        typeof sampleId !== 'string' || (sampleId && !SAMPLE_ID.test(sampleId))) {
      return { ok: false, code: 'ACTION', message: '缺少有效的图片提交编号' };
    }
    const mismatch = scopeMismatch(readScope(expected));
    if (mismatch) return mismatch;
    if (sampleId) {
      const api = createWarehouseApi(() => data.state, () => {});
      const sample = await api.getSample(sampleId);
      if (!sample?.sample.canEdit) return { ok: false, code: 'REJECTED', message: '当前样品不可编辑' };
    } else {
      const deniedUpload = newAttachmentDenied(requestId);
      if (deniedUpload) return deniedUpload;
    }
    if (action === PHOTO_RESERVE) return { ok: true, data: (photoUpload as ReturnType<typeof createPhotoUpload>).reserve(scope, sampleId, requestId) };
    const fileId = await (photoUpload as ReturnType<typeof createPhotoUpload>).finalize(scope, sampleId, requestId, stagedId);
    return fileId ? { ok: true, data: { fileId } }
      : { ok: false, code: 'IMAGE', message: '图片归档未完成，请重新提交 JPG 或 PNG 照片' };
  }
  async function uploadSheet(args: [string, unknown, string, string, unknown], { initial, data, scope, scopeMismatch, newAttachmentDenied }: UploadRequest, member: { role: string }) {
    const { accountId: identity, memberId: userId } = scope;
    if (initial || !validStorage || !filePrefix || !sheetKey || !upload) return { ok: false, code: 'SETUP', message: '商品信息表存储尚未配置' };
    const [name, encoded, requestId, sampleId, expected] = args;
    const mismatch = scopeMismatch(expected); if (mismatch) return mismatch;
    if (!sheetName(name) || !REQUEST_ID.test(requestId || '') || (sampleId && !isSampleId(sampleId))) {
      return { ok: false, code: 'REJECTED', message: '商品信息表文件或提交编号无效' };
    }
    if (!sampleId) {
      const deniedUpload = newAttachmentDenied(requestId);
      if (deniedUpload) return deniedUpload;
    }
    if (sampleId && !data.state.samples.some((v) => v.id === sampleId && !v.deleted &&
      (member.role === 'admin' || (v.ownerId === userId && v.submitterId === userId && !v.handoverPending)))) {
      return { ok: false, code: 'REJECTED', message: '不能为此样品上传信息表' };
    }
    if (typeof encoded !== 'string' || encoded.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      return { ok: false, code: 'REJECTED', message: '信息表须在 512 KiB 以内' };
    }
    const bytes = Buffer.from(encoded, 'base64');
    const ext = name.split('.').pop()!.toLowerCase() as 'pdf' | 'xls' | 'xlsx';
    const signature = { pdf: '255044462d', xls: 'd0cf11e0a1b11ae1', xlsx: '504b0304' }[ext];
    if (bytes.length > 524288 || !bytes.subarray(0, signature.length / 2).equals(Buffer.from(signature, 'hex'))) {
      return { ok: false, code: 'REJECTED', message: '信息表格式与文件内容不符或文件过大' };
    }
    const ownerScope = sampleId || requestId;
    const digest = createHash('sha256').update(bytes).digest('hex');
    const path = imageDirectory + 'sheets/' + identity + '/' + ownerScope + '/' + digest + '.' + ext;
    const fileId = await upload(path, bytes);
    if (fileId !== filePrefix + path) return { ok: false, code: 'SETUP', message: '信息表存储目标不匹配' };
    return { ok: true, data: { name, fileId, ticket: sheetTicket(identity, ownerScope, fileId, name) } };
  }
  async function uploadImage(args: unknown[], OPENID: string, initial: boolean) {
    if (directPhotoUpload) return { ok: false, code: 'IMAGE', message: '请重新进入页面后使用图片直传' };
    const [encoded] = args;
    if (initial || !filePrefix) return { ok: false, code: 'SETUP', message: '云图片存储尚未配置，请联系管理员' };
    if (typeof encoded !== 'string' || encoded.length > 699052 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
      return { ok: false, code: 'IMAGE', message: '图片大小须在 512 KiB 以内' };
    }
    const buffer = Buffer.from(encoded, 'base64');
    const format = imageFormat(buffer);
    if ((format !== 'jpg' && format !== 'png') || buffer.length > 524288) return { ok: false, code: 'IMAGE', message: '仅支持 512 KiB 以内的 JPG 或 PNG' };
    const path = imagePath(OPENID, imageDirectory) + randomUUID() + '.' + format;
    const fileId = await upload(path, buffer);
    if (demoRelease && fileId !== filePrefix + path) {
      return { ok: false, code: 'IMAGE', message: '图片存储目标未通过校验，请联系管理员' };
    }
    return { ok: true, data: { fileId } };
  }
  return { workspaceId, createEnv, validStorage, sheetKey, sheetTicket, inImageScope, photoUpload, directPhotoUpload, stagePhoto, uploadSheet, uploadImage };
}
