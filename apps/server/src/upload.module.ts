import { createHash } from 'node:crypto';
import { permissionCode, errorCode, officeMime } from '@senche/constants';
import { Body, Controller, Get, Inject, Module, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { AuthError } from '@senche/database/auth';
import { documentFormat, imageFormat } from '@senche/database/image-format';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';
import { createNativeStorage, type NativeStorage } from './native-storage.js';
import type { Runtime } from './runtime.js';

const fileMetadata = z.object({
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', ...Object.values(officeMime)]),
  sampleId: z.string().min(1).max(128).optional(),
});
export const attachmentLimit = 10 * 1024 * 1024;
const downloadKey = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^cloud:\/\//);

function validateBytes(bytes: Buffer, mime: string) {
  const format = imageFormat(bytes);
  const imageMime = format === 'jpg' ? 'image/jpeg' : format ? `image/${format}` : '';
  if (mime === imageMime) return;
  const document = documentFormat(bytes);
  if (!document || mime !== officeMime[document])
    throw new AuthError(errorCode.invalidArgument, '文件内容与类型不匹配', 400);
}

@Controller('attachments')
class UploadController {
  constructor(
    @Inject(StageTwoService) private readonly service: StageTwoService,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}
  @Post()
  async upload(
    @Req() req: AuthRequest,
    @Body() body: unknown,
    @Query('sampleId') sampleId: unknown,
  ) {
    if (
      !req.principal.permissions.some(
        (perm) =>
          perm === permissionCode.sampleRecordCreate ||
          perm === permissionCode.sampleRecordUpdate ||
          perm === permissionCode.inboundReceive ||
          perm === permissionCode.warehouseSupplierManage,
      )
    )
      throw new AuthError(errorCode.forbidden, '需要提报或收样权限', 403);
    const parsed = fileMetadata.safeParse({ mime: req.get('content-type'), sampleId });
    if (!parsed.success || !Buffer.isBuffer(body) || !body.length || body.length > attachmentLimit)
      throw new AuthError(errorCode.invalidArgument, '不支持该文件类型或大小', 400);
    const spec = parsed.data;
    const bytes = body;
    validateBytes(bytes, spec.mime);
    const allocated = await this.service.run(req, 'uploads.allocate', {
      mime: spec.mime,
      bytes: bytes.length,
      sample_id: spec.sampleId ?? null,
      content_digest: createHash('sha256').update(bytes).digest('hex'),
    });
    const data = z
      .object({
        id: z.string(),
        object_key: z.string().optional(),
        status: z.enum(['pending', 'ready']),
      })
      .parse(allocated.data);
    if (data.status === 'ready') return allocated;
    if (!data.object_key)
      throw new AuthError(errorCode.unavailable, '附件上传正在处理，请使用原请求重试', 503);

    const objectKey = data.object_key;
    const fileId = await this.storage.upload(objectKey, bytes);
    const completion = { object_key: objectKey, file_id: fileId };
    try {
      return await this.service.run(req, 'uploads.complete', completion, data.id);
    } catch (error) {
      if (!(error instanceof AuthError) || error.status >= 500) {
        // The write may have committed. Replay the same completion without changing storage.
        return await this.service.run(req, 'uploads.complete', completion, data.id);
      }
      // Only a confirmed pending-to-failed transition fences a concurrent completion.
      const aborted = await this.service
        .run(req, 'uploads.abort', { object_key: objectKey }, data.id)
        .catch(() => undefined);
      if (aborted) await this.storage.remove(fileId).catch(() => undefined);
      throw error;
    }
  }
  @Get('url')
  async url(@Req() req: AuthRequest, @Query('key') key: unknown) {
    const parsed = downloadKey.safeParse(key);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '附件标识无效', 400);
    const checked = await this.service.run(req, 'uploads.download', { object_key: parsed.data });
    return {
      ok: true,
      data: {
        url: await this.storage.temporaryUrl(parsed.data, 300),
        expires_in: 300,
        ...(checked.data as object),
      },
    };
  }
}
@Module({
  controllers: [UploadController],
  providers: [
    {
      provide: 'SENCHE_STORAGE',
      useFactory: (runtime: Runtime) => createNativeStorage(runtime),
      inject: ['SENCHE_RUNTIME'],
    },
  ],
  exports: ['SENCHE_STORAGE'],
})
export class UploadModule {}
