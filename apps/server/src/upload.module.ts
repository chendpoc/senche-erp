import { uploadEnvironment } from '../config/env.ts';
import { permissionCode, errorCode } from '@senche/constants';
import { Body, Controller, Inject, Module, Post, Req } from '@nestjs/common';
import COS from 'cos-nodejs-sdk-v5';
import { z } from 'zod';
import { AuthError } from '@senche/warehouse/postgres/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

const file = z.strictObject({
  mime: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  bytes: z
    .number()
    .int()
    .positive()
    .max(10 * 1024 * 1024),
});

@Controller('attachments')
class UploadController {
  constructor(@Inject(StageTwoService) private readonly service: StageTwoService) {}
  @Post('sign')
  async sign(@Req() req: AuthRequest, @Body() body: unknown) {
    if (
      !req.principal.permissions.some((perm) =>
        [
          permissionCode.sampleRecordCreate,
          permissionCode.inboundReceive,
          permissionCode.warehouseSupplierManage,
        ].some((required) => required === perm),
      )
    )
      throw new AuthError(errorCode.forbidden, '需要提报或收样权限', 403);
    const spec = file.safeParse(body);
    if (!spec.success)
      throw new AuthError(errorCode.invalidArgument, '不支持该文件类型或大小', 400);
    const config = uploadEnvironment();
    if (!config.success) throw new AuthError(errorCode.unavailable, '附件存储尚未配置', 503);
    const {
      data: { object_key },
    } = await this.service.run(req, 'uploads.allocate', spec.data);
    const c = config.data;
    const cos = new COS({
      SecretId: c.TENCENTCLOUD_SECRETID,
      SecretKey: c.TENCENTCLOUD_SECRETKEY,
      SecurityToken: c.TENCENTCLOUD_SESSIONTOKEN,
    });
    const headers = {
      'Content-Disposition': 'attachment',
      'Content-Type': spec.data.mime,
      'Content-Length': String(spec.data.bytes),
      'x-cos-forbid-overwrite': 'true',
    };
    const url = await new Promise<string>((resolve, reject) =>
      cos.getObjectUrl(
        {
          Method: 'PUT',
          Protocol: 'https:',
          Bucket: c.SENCHE_ATTACHMENT_BUCKET,
          Region: c.SENCHE_ATTACHMENT_REGION,
          Key: object_key,
          Headers: headers,
          Sign: true,
          Expires: 120,
        },
        (err, result) =>
          err
            ? reject(new AuthError(errorCode.unavailable, '暂时无法签发上传地址', 503))
            : resolve(result.Url),
      ),
    );
    return { ok: true, data: { object_key, url, method: 'PUT', headers, expires_in: 120 } };
  }
}
@Module({ controllers: [UploadController] })
export class UploadModule {}
