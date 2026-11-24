const { createHash, createHmac, randomUUID, timingSafeEqual } = require('node:crypto');

const MAX_PHOTO_BYTES = 5_000_000;
const UPLOAD_WINDOW_MS = 15 * 60_000;
const STAGED_NAME = /^(\d{13})-([a-f0-9-]{36})-([a-f0-9]{64})\.upload$/;
const SEALED_NAME = /^([a-f0-9]{64})-([a-f0-9]{64})\.(jpg|png)$/;

function safeEqual(a, b) {
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

function createPhotoUpload({ filePrefix, directory, key, download, upload }) {
  const staging = (scope) => directory + 'incoming/' + scope.accountId + '/';
  const sealed = (scope) => directory + scope.accountId + '/direct/';
  const sign = (purpose, scope, sampleId, requestId, ...details) => createHmac('sha256', key)
    .update(JSON.stringify(['senche-photo-v1', purpose, filePrefix, directory, scope.id,
      scope.memberId, scope.accountId, sampleId, requestId, ...details])).digest('hex');

  return {
    reserve(scope, sampleId, requestId) {
      const expiry = String(Date.now() + UPLOAD_WINDOW_MS);
      const nonce = randomUUID();
      const signature = sign('stage', scope, sampleId, requestId, expiry, nonce);
      const cloudPath = staging(scope) + `${expiry}-${nonce}-${signature}.upload`;
      return { cloudPath, fileId: filePrefix + cloudPath };
    },
    async finalize(scope, sampleId, requestId, stagedId) {
      const root = filePrefix + staging(scope);
      const parts = typeof stagedId === 'string' && stagedId.startsWith(root) &&
        STAGED_NAME.exec(stagedId.slice(root.length));
      if (!parts) return null;
      const [, expiry, nonce, signature] = parts;
      if (!safeEqual(signature, sign('stage', scope, sampleId, requestId, expiry, nonce)) ||
          Number(expiry) < Date.now()) return null;
      const bytes = await download(stagedId);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_PHOTO_BYTES) return null;
      const jpg = bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
      const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      if (!jpg && !png) return null;
      const ext = jpg ? 'jpg' : 'png';
      // Hash the verified bytes so concurrent retries can only write the same bytes to the same object.
      const digest = createHash('sha256').update(bytes).digest('hex');
      const mac = sign('sealed', scope, sampleId, requestId, digest, ext);
      const cloudPath = sealed(scope) + `${digest}-${mac}.${ext}`;
      const fileId = await upload(cloudPath, bytes);
      return fileId === filePrefix + cloudPath ? fileId : null;
    },
    accepts(fileId, scope, sampleId, requestId) {
      const root = filePrefix + sealed(scope);
      const parts = fileId.startsWith(root) && SEALED_NAME.exec(fileId.slice(root.length));
      if (!parts) return false;
      const [, digest, signature, ext] = parts;
      return safeEqual(signature, sign('sealed', scope, sampleId, requestId, digest, ext));
    },
  };
}

module.exports = { createPhotoUpload, MAX_PHOTO_BYTES };
