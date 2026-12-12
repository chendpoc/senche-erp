import { errorCode, httpHeader } from '@senche/constants';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { Response } from 'express';
import { AuthError } from '@senche/database/auth';
import type { AuthRequest } from './auth.guard.js';
import { ExcelService } from './excel.service.js';
import { UploadModule } from './upload.module.js';

const ids = z
  .array(z.string().trim().min(1).max(160))
  .min(1)
  .max(2000)
  .refine((values) => new Set(values).size === values.length);
const sampleIds = z.preprocess(
  (value) => (typeof value === 'string' ? value.split(',') : value),
  ids,
);
const ledger = z.strictObject({
  sampleIds: sampleIds.optional(),
  categoryId: z.string().trim().min(1).max(160).optional(),
  supplierId: z.string().trim().min(1).max(160).optional(),
  ownerId: z.string().trim().min(1).max(160).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(5000),
});
function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new AuthError(errorCode.invalidArgument, 'Excel 查询参数无效', 400);
  return result.data;
}
function download(res: Response, name: string, bytes: Buffer) {
  res.status(200).set({
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}.xlsx`,
    'Content-Length': String(bytes.length),
  });
  res.send(bytes);
}

@ApiTags('Excel')
@Controller('excel')
class ExcelController {
  constructor(@Inject(ExcelService) private readonly service: ExcelService) {}
  @Get('template')
  async template(
    @Req() req: AuthRequest,
    @Query('sampleIds') input: unknown,
    @Res() res: Response,
  ) {
    download(res, '买手&小心基础台账', await this.service.template(req, parse(sampleIds, input)));
  }
  @Get('ledger')
  async ledger(@Req() req: AuthRequest, @Query() input: unknown, @Res() res: Response) {
    download(res, '样品台账', await this.service.ledger(req, parse(ledger, input)));
  }
  @Post('preview')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  preview(@Req() req: AuthRequest, @Body() input: unknown) {
    return this.service.preview(req, input);
  }
  @Post('commit')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  commit(@Req() req: AuthRequest, @Body() input: unknown) {
    return this.service.commit(req, input);
  }
}
@Module({
  imports: [UploadModule],
  controllers: [ExcelController],
  providers: [ExcelService],
  exports: [ExcelService],
})
export class ExcelModule {}
