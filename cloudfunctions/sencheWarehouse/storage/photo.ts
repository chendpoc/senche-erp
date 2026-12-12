import { uploadLimit } from '@senche/constants';
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { imageFormat } from '@senche/database/image-format';

type PhotoScope = { id: string; memberId: string; accountId: string };
type PhotoStore = {
  filePrefix: string;
  directory: string;
  key: string;
  download: (fileId: string) => Promise<Buffer | null>;
  upload: (cloudPath: string, bytes: Buffer) => Promise<string>;
};

export const MAX_PHOTO_BYTES = uploadLimit.samplePhotoBytes;
const UPLOAD_WINDOW_MS = 15 * 60_000;
const STAGED_NAME = /^(\d{13})-([a-f0-9-]{36})-([a-f0-9]{64})\.upload$/;
const SEALED_NAME = /^([a-f0-9]{64})-([a-f0-9]{64})\.(jpg|png)$/;

function safeEqual(a: string, b: string) {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

export function createPhotoUpload({ filePrefix, directory, key, download, upload }: PhotoStore) {
  const staging = (scope: PhotoScope) => directory + 'incoming/' + scope.accountId + '/';
  const sealed = (scope: PhotoScope) => directory + scope.accountId + '/direct/';
  const sign = (purpose: 'stage' | 'sealed', scope: PhotoScope, sampleId: string, requestId: string, ...details: string[]) => createHmac('sha256', key)
    .update(JSON.stringify(['senche-photo-v1', purpose, filePrefix, directory, scope.id,
      scope.memberId, scope.accountId, sampleId, requestId, ...details])).digest('hex');

  return {
    reserve(scope: PhotoScope, sampleId: string, requestId: string) {
      const expiry = String(Date.now() + UPLOAD_WINDOW_MS);
      const nonce = randomUUID();
      const signature = sign('stage', scope, sampleId, requestId, expiry, nonce);
      const cloudPath = staging(scope) + `${expiry}-${nonce}-${signature}.upload`;
      return { cloudPath, fileId: filePrefix + cloudPath };
    },
    async finalize(scope: PhotoScope, sampleId: string, requestId: string, stagedId: unknown) {
      const root = filePrefix + staging(scope);
      if (typeof stagedId !== 'string') return null;
      const parts = stagedId.startsWith(root) &&
        STAGED_NAME.exec(stagedId.slice(root.length));
      if (!parts) return null;
      const [, expiry, nonce, signature] = parts;
      if (!safeEqual(signature, sign('stage', scope, sampleId, requestId, expiry, nonce)) ||
          Number(expiry) < Date.now()) return null;
      const bytes = await download(stagedId);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_PHOTO_BYTES) return null;
      const ext = imageFormat(bytes);
      if (ext !== 'jpg' && ext !== 'png') return null;
      // Hash the verified bytes so concurrent retries can only write the same bytes to the same object.
      const digest = createHash('sha256').update(bytes).digest('hex');
      const mac = sign('sealed', scope, sampleId, requestId, digest, ext);
      const cloudPath = sealed(scope) + `${digest}-${mac}.${ext}`;
      const fileId = await upload(cloudPath, bytes);
      return fileId === filePrefix + cloudPath ? fileId : null;
    },
    accepts(fileId: string, scope: PhotoScope, sampleId: string, requestId: string) {
      const root = filePrefix + sealed(scope);
      const parts = fileId.startsWith(root) && SEALED_NAME.exec(fileId.slice(root.length));
      if (!parts) return false;
      const [, digest, signature, ext] = parts;
      return safeEqual(signature, sign('sealed', scope, sampleId, requestId, digest, ext));
    },
  };
}
