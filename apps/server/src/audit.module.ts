import { errorCode } from '@senche/constants';
import { Controller, Get, Inject, Module, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { Response } from 'express';
import { AuthError } from '@senche/database/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';
import { ExcelService } from './excel.service.js';
import { ExcelModule } from './excel.module.js';

const filters = {
  module: z.string().trim().min(1).max(64).optional(),
  actorId: z.string().trim().min(1).max(160).optional(),
  action: z.string().trim().min(1).max(160).optional(),
  objectId: z.string().trim().min(1).max(160).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
};
const listing = z.strictObject({
  ...filters,
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
const exporting = z.strictObject({
  ...filters,
  limit: z.coerce.number().int().min(1).max(5000).default(5000),
});
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError(errorCode.invalidArgument, '审计查询参数无效', 400);
  return result.data;
}

@ApiTags('Audit')
@Controller('audit')
class AuditController {
  constructor(
    @Inject(StageTwoService) private readonly stage: StageTwoService,
    @Inject(ExcelService) private readonly excel: ExcelService,
  ) {}
  @Get()
  list(@Req() req: AuthRequest, @Query() input: unknown) {
    return this.stage.run(req, 'audit.list', parse(listing, input));
  }
  @Get('export')
  async export(@Req() req: AuthRequest, @Query() input: unknown, @Res() res: Response) {
    const bytes = await this.excel.audit(req, parse(exporting, input));
    res.status(200).set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition':
        "attachment; filename*=UTF-8''%E5%AE%A1%E8%AE%A1%E6%97%A5%E5%BF%97.xlsx",
      'Content-Length': String(bytes.length),
    });
    res.send(bytes);
  }
}
@Module({ imports: [ExcelModule], controllers: [AuditController] })
export class AuditModule {}
