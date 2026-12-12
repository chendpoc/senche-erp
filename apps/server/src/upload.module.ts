import { permissionCode, errorCode } from '@senche/constants';
import { Body, Controller, Get, Inject, Module, Post, Query, Req } from '@nestjs/common';
import { z } from 'zod';
import { AuthError } from '@senche/database/auth';
import { imageFormat } from '@senche/database/image-format';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';
import { createNativeStorage, type NativeStorage } from './native-storage.js';
import type { Runtime } from './runtime.js';

const file = z.strictObject({
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  bytes: z
    .number()
    .int()
    .positive()
    .max(10 * 1024 * 1024),
  contentBase64: z
    .string()
    .min(4)
    .max(14_000_000)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  sampleId: z.string().min(1).max(128).optional(),
});
const downloadKey = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^cloud:\/\//);

function validBytes(spec: z.infer<typeof file>) {
  const bytes = Buffer.from(spec.contentBase64, 'base64');
  const format = imageFormat(bytes);
  const imageMime = format === 'jpg' ? 'image/jpeg' : format ? `image/${format}` : '';
  const validMime =
    spec.mime === imageMime ||
    (spec.mime === 'application/pdf' && bytes.toString('ascii', 0, 5) === '%PDF-');
  if (!validMime || bytes.length !== spec.bytes || bytes.toString('base64') !== spec.contentBase64)
    throw new AuthError(errorCode.invalidArgument, '文件内容、类型或大小不匹配', 400);
  return bytes;
}

@Controller('attachments')
class UploadController {
  constructor(
    @Inject(StageTwoService) private readonly service: StageTwoService,
    @Inject('SENCHE_STORAGE') private readonly storage: NativeStorage,
  ) {}
  @Post()
  async upload(@Req() req: AuthRequest, @Body() body: unknown) {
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
    const parsed = file.safeParse(body);
    if (!parsed.success)
      throw new AuthError(errorCode.invalidArgument, '不支持该文件类型、大小或编码', 400);
    const spec = parsed.data;
    const allocated = await this.service.run(req, 'uploads.allocate', {
      mime: spec.mime,
      bytes: spec.bytes,
      sample_id: spec.sampleId ?? null,
    });
    const data = z
      .object({ object_key: z.string(), status: z.string().optional() })
      .parse(allocated.data);
    if (data.status === 'ready') return { ok: true, data: { object_key: data.object_key } };
    let bytes: Buffer;
    try {
      bytes = validBytes(spec);
    } catch (error) {
      await this.service
        .run(req, 'uploads.abort', { object_key: data.object_key })
        .catch(() => undefined);
      throw error;
    }
    let fileId = '';
    try {
      fileId = await this.storage.upload(data.object_key, bytes);
      const completed = await this.service.run(req, 'uploads.complete', {
        object_key: data.object_key,
        file_id: fileId,
      });
      return { ok: true, data: completed.data };
    } catch (error) {
      if (fileId) await this.storage.remove(fileId).catch(() => undefined);
      await this.service
        .run(req, 'uploads.abort', { object_key: data.object_key })
        .catch(() => undefined);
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
