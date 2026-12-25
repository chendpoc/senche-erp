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
import { ExcelWorkflowService } from './excel-workflow.service.js';
import { SampleTemplateService } from './sample-template.service.js';
import { ExcelService } from './excel.service.js';
import { SampleModule } from './sample.module.js';
import { SampleWorkflowService } from './sample-workflow.service.js';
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
const archiveFormat = z.enum(['xlsx', 'zip']);
const flag = z.enum(['', 'true', 'false']).optional();
const filters = z.strictObject({
  q: z.string().optional(),
  categoryId: z.string().optional(),
  ownerId: z.string().optional(),
  supplierId: z.string().optional(),
  roster: z.enum(['', 'all', 'true', 'false']).optional(),
  missing: flag,
  stock: flag,
  received: flag,
  expiry: z.enum(['', 'soon', 'expired', 'ok']).optional(),
  decisions: z.strictObject({ qa: z.string(), bid: z.string(), decision: z.string() }).optional(),
});
const archive = z.discriminatedUnion('scope', [
  z.strictObject({
    kind: z.literal('archive'),
    format: archiveFormat,
    scope: z.literal('selected'),
    sampleIds: ids,
  }),
  z.strictObject({
    kind: z.literal('archive'),
    format: archiveFormat,
    scope: z.literal('filtered'),
    filters,
  }),
  z.strictObject({ kind: z.literal('archive'), format: archiveFormat, scope: z.literal('all') }),
]);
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
  constructor(
    @Inject(SampleWorkflowService) private readonly samples: SampleWorkflowService,
    @Inject(SampleTemplateService) private readonly sampleForms: SampleTemplateService,
    @Inject(ExcelService) private readonly service: ExcelService,
    @Inject(ExcelWorkflowService) private readonly workflow: ExcelWorkflowService,
  ) {}

  @Post('workflow')
  @HttpCode(200)
  execute(@Req() req: AuthRequest, @Body() body: unknown) {
    const { action, input } = parse(
      z.strictObject({
        action: z.enum([
          'excel.listTemplates',
          'excel.saveTemplate',
          'excel.toggleTemplate',
          'excel.exportTemplate',
          'excel.stageAttachment',
          'excel.previewImport',
          'excel.commitImport',
          'excel.getJob',
          'excel.templatePreview',
        ]),
        input: z.record(z.string(), z.unknown()),
      }),
      body,
    );
    return this.workflow.run(req, action, input);
  }
  @Post('export')
  @HttpCode(200)
  cloudExport(@Req() req: AuthRequest, @Body() body: unknown) {
    if (body && typeof body === 'object' && 'kind' in body && body.kind === 'archive') {
      const data = parse(archive, body);
      return this.service.archive(
        req,
        this.samples,
        data.format,
        data.scope === 'selected'
          ? { sampleIds: data.sampleIds }
          : data.scope === 'filtered'
            ? data.filters
            : {},
      );
    }
    const { kind, ...input } = parse(ledger.extend({ kind: z.enum(['ledger', 'template']) }), body);
    if (kind === 'template') parse(ids, input.sampleIds);
    return this.service.cloudExport(req, kind, input);
  }
  @Post('sample-forms/source')
  async saveSource(@Req() req: AuthRequest, @Body() body: unknown) {
    return { ok: true, data: await this.sampleForms.register(req, body) };
  }
  @Get('sample-forms/options')
  async sampleFormOptions(@Req() req: AuthRequest, @Query('sampleId') sampleId: string) {
    return {
      ok: true,
      data: await this.sampleForms.options(req, parse(z.string().min(1), sampleId)),
    };
  }
  @Get('sample-forms/download')
  async sampleFormDownload(
    @Req() req: AuthRequest,
    @Query('sampleId') sampleId: string,
    @Query('sheet') sheet: string | undefined,
    @Res() res: Response,
  ) {
    download(
      res,
      sheet || '样品表单',
      await this.sampleForms.download(req, parse(z.string().min(1), sampleId), sheet),
    );
  }
  @Get('history')
  history(@Req() req: AuthRequest) {
    return this.service.history(req);
  }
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
  async preview(@Req() req: AuthRequest, @Body() input: unknown) {
    return { ok: true, data: await this.service.preview(req, input) };
  }
  @Post('commit')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  commit(@Req() req: AuthRequest, @Body() input: unknown) {
    return this.service.commit(req, input);
  }
}
@Module({
  imports: [UploadModule, SampleModule],
  controllers: [ExcelController],
  providers: [SampleTemplateService, ExcelService, ExcelWorkflowService],
  exports: [ExcelService],
})
export class ExcelModule {}
