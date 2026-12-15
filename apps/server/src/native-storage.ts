import cloudbase from '@cloudbase/node-sdk';

import { errorCode, productionTarget } from '@senche/constants';
import { AuthError } from '@senche/database/auth';

const succeeded = (code: unknown) => code === 'SUCCESS' || code === 0 || code === '0';

export interface NativeStorage {
  upload(cloudPath: string, bytes: Buffer): Promise<string>;
  read?(fileId: string): Promise<Buffer>;
  temporaryUrl(fileId: string, maxAge: number): Promise<string>;
  remove(fileId: string): Promise<void>;
}

export function createNativeStorage(runtime: {
  shared?: { apiKey: string };
  storageApiKey?: string;
  nativeStorage?: NativeStorage;
}): NativeStorage {
  let app: ReturnType<typeof cloudbase.init> | undefined;
  const client = () => {
    const key = runtime.storageApiKey ?? runtime.shared?.apiKey;
    if (!key) throw new AuthError(errorCode.unavailable, '原生附件存储尚未配置', 503);
    app ??= cloudbase.init({
      env: productionTarget.envId,
      region: 'ap-shanghai',
      accessKey: key,
    });
    return app;
  };
  return {
    async upload(cloudPath, bytes) {
      if (runtime.nativeStorage) return runtime.nativeStorage.upload(cloudPath, bytes);
      const result = await client().uploadFile({
        cloudPath: cloudPath.startsWith('excel/') ? 'senche-erp/' + cloudPath : cloudPath,
        fileContent: bytes,
      });
      if (!result.fileID) throw new AuthError(errorCode.unavailable, '附件上传失败', 503);
      return result.fileID;
    },
    async read(fileId) {
      if (runtime.nativeStorage?.read) return runtime.nativeStorage.read(fileId);
      const { fileContent } = await client().downloadFile({ fileID: fileId });
      if (!Buffer.isBuffer(fileContent))
        throw new AuthError(errorCode.unavailable, '文件读取失败', 503);
      return fileContent;
    },
    async temporaryUrl(fileId, maxAge) {
      if (runtime.nativeStorage) return runtime.nativeStorage.temporaryUrl(fileId, maxAge);
      const result = await client().getTempFileURL({ fileList: [{ fileID: fileId, maxAge }] });
      const file = result.fileList.find((item) => item.fileID === fileId);
      if (!file || !succeeded(file.code) || !file.tempFileURL)
        throw new AuthError(errorCode.unavailable, '附件下载地址签发失败', 503);
      return file.tempFileURL;
    },
    async remove(fileId) {
      if (runtime.nativeStorage) return runtime.nativeStorage.remove(fileId);
      const result = await client().deleteFile({ fileList: [fileId] });
      const file = result.fileList.find((item) => item.fileID === fileId);
      if (file && !succeeded(file.code))
        throw new AuthError(errorCode.unavailable, '孤立附件清理失败', 503);
    },
  };
}
