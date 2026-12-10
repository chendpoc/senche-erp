import { errorCode } from '@senche/constants';
import { Controller, Get, Inject, Module, Query, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthError } from '@senche/warehouse/postgres/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

const query = z.strictObject({
  code: z.string().trim().min(1).max(500),
  mode: z.enum(['normal', 'presentation']).default('normal'),
});
@ApiTags('QR code')
@Controller('qrcode')
class QrcodeController {
  constructor(@Inject(StageTwoService) private readonly service: StageTwoService) {}
  @Get('resolve')
  resolve(@Req() req: AuthRequest, @Query() input: unknown) {
    const result = query.safeParse(input);
    if (!result.success) throw new AuthError(errorCode.invalidArgument, '扫码参数无效', 400);
    return this.service.run(req, 'qrcode.resolve', result.data);
  }
}
@Module({ controllers: [QrcodeController] })
export class QrcodeModule {}
