import { Controller, Get, Inject, Module, Param, Req } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthError } from '@senche/warehouse/postgres/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

@ApiTags('Operations')
@Controller('operations')
class OperationController {
  constructor(@Inject(StageTwoService) private readonly service: StageTwoService) {}

  @Get(':key')
  result(@Req() req: AuthRequest, @Param('key') key: string) {
    const parsed = z
      .string()
      .regex(/^[A-Za-z0-9._:-]{1,128}$/)
      .safeParse(key);
    if (!parsed.success) throw new AuthError('INVALID_ARGUMENT', '操作编号无效', 400);
    return this.service.run(req, 'operations.result', { key: parsed.data });
  }
}

@Module({ controllers: [OperationController] })
export class OperationModule {}
