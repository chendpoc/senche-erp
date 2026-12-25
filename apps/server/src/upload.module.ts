import { createHash } from 'node:crypto';
import { permissionCode, errorCode, officeMime } from '@senche/constants';
import { Body, Controller, Get, Inject, Module, Post, Query, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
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

function uploadName(req: AuthRequest) {
  const value = req.get('x-file-name');
  if (!value) return undefined;
  try {
    const name = decodeURIComponent(value);
    if (name.length <= 255 && !/[\\/\p{Cc}]/u.test(name)) return name;
  } catch {
    // Invalid percent encoding.
  }
  throw new AuthError(errorCode.invalidArgument, '文件名无效', 400);
}

const extensions = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', ...officeMime };

function downloadName(mime: string, name?: string) {
  const extension = Object.entries(extensions).find(([, type]) => type === mime)?.[0] ?? 'bin';
  const suffix = name?.split('.').pop()?.toLowerCase();
  if (
    name &&
    name.lastIndexOf('.') > 0 &&
    !/[\\/\p{Cc}\u202a-\u202e]/u.test(name) &&
    (suffix === extension || (extension === 'jpg' && suffix === 'jpeg'))
  )
    return name;
  return '附件.' + extension;
}

export async function sendAttachment(
  storage: NativeStorage,
  res: Response,
  key: string,
  metadata: { mime: string; original_name?: string },
) {
  if (!storage.read) throw new AuthError(errorCode.unavailable, '文件读取失败', 503);
  const name = downloadName(metadata.mime, metadata.original_name);
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16),
  );
  const bytes = await storage.read(key);
  res
    .set({
      'Content-Type': metadata.mime,
      'Content-Disposition': `attachment; filename*=UTF-8''${encoded}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(bytes);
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
    const originalName = uploadName(req);
    const allocated = await this.service.run(req, 'uploads.allocate', {
      mime: spec.mime,
      ...(originalName ? { original_name: originalName } : {}),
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
  private async authorize(req: AuthRequest, key: unknown) {
    const parsed = downloadKey.safeParse(key);
    if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '附件标识无效', 400);
    const checked = await this.service.run(req, 'uploads.download', { object_key: parsed.data });
    return {
      key: parsed.data,
      metadata: z
        .object({ mime: z.string(), bytes: z.number(), original_name: z.string().optional() })
        .passthrough()
        .parse(checked.data),
    };
  }

  @Get('download')
  async download(@Req() req: AuthRequest, @Query('key') key: unknown, @Res() res: Response) {
    const file = await this.authorize(req, key);
    return sendAttachment(this.storage, res, file.key, file.metadata);
  }

  @Get('url')
  async url(@Req() req: AuthRequest, @Query('key') key: unknown) {
    const file = await this.authorize(req, key);
    return {
      ok: true,
      data: {
        url: await this.storage.temporaryUrl(file.key, 300),
        expires_in: 300,
        ...file.metadata,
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
