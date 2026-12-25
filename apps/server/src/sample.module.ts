import { errorCode, deliveryMode, httpHeader, samplePhotoKinds } from '@senche/constants';
import {
  Body,
  Controller,
  Get,
  Inject,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthError } from '@senche/database/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';
import { SampleWorkflowService } from './sample-workflow.service.js';
import { UploadModule } from './upload.module.js';

const id = z.string().trim().min(1).max(160);
const historyPage = z.coerce.number().int().min(1).max(100000).default(1);
const shortText = z.string().trim().min(1).max(200);
const revision = z.strictObject({ version: z.number().int().positive() });
const freight = z.strictObject({ carrier: shortText, trackingNumber: shortText });
const listing = z
  .strictObject({
    page: z.coerce.number().int().min(1).max(100000).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
    categoryId: id.optional(),
    supplierId: id.optional(),
    minPrice: z.coerce.number().nonnegative().optional(),
    maxPrice: z.coerce.number().nonnegative().optional(),
    keyword: z.string().trim().max(128).optional(),
    stageLabel: z.string().trim().min(1).max(200).optional(),
    inventoryStatus: z.enum(['not_stocked', 'stored']).optional(),
    shelfId: id.optional(),
    exactCode: id.optional(),
    status: z
      .enum(['pending', 'review_pending', 'transit', 'stored', 'sealed', 'onsite'])
      .optional(),
    ownerId: id.optional(),
    submitterId: id.optional(),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .refine(
    (value) =>
      value.minPrice === undefined ||
      value.maxPrice === undefined ||
      value.minPrice <= value.maxPrice,
  )
  .refine((value) => !value.from || !value.to || value.from <= value.to);
const documents = z
  .array(
    z.strictObject({
      name: z.string().min(5).max(180),
      fileId: z.string().max(512),
      kind: z.literal('检测报告').optional(),
    }),
  )
  .max(10)
  .optional();
const photoKinds = z
  .array(z.enum(['', ...samplePhotoKinds]))
  .max(20)
  .optional();
const files = z.array(z.string().min(1).max(512)).max(20);
const notes = z.string().trim().max(4000);
const sample = z
  .strictObject({
    name: shortText,
    supplierId: id.optional(),
    categoryId: id,
    deliveryMode: z.enum([deliveryMode.courier, deliveryMode.onsite]),
    carrier: shortText.optional(),
    trackingNumber: shortText.optional(),
    material: z.strictObject({
      quantity: z.number().int().min(1).max(100000).default(1),
      referencePrice: z.number().nonnegative().max(1000000000).optional(),
      productImages: files.min(1),
      documents,
      photoKinds,
      parameters: notes.optional(),
      factoryEndorsement: notes.optional(),
      qualifications: files.optional(),
      capacity: notes.optional(),
      notes: notes.min(1),
    }),
  })
  .refine(
    (v) =>
      (v.carrier === undefined) === (v.trackingNumber === undefined) &&
      (v.deliveryMode === deliveryMode.courier || !v.carrier),
  );
const update = revision
  .extend({
    name: shortText.optional(),
    supplierId: id.optional(),
    categoryId: id.optional(),
    carrier: shortText.optional(),
    trackingNumber: shortText.optional(),
    shelfId: id.optional(),
    move: z
      .strictObject({ fromShelfId: id, shelfId: id, unitIds: z.array(id).min(1).max(10000) })
      .optional(),
    shortClose: z
      .strictObject({ reason: shortText, actualReceivedQuantity: z.number().int().nonnegative() })
      .optional(),
    status: z.enum(['stored', 'sealed']).optional(),
    tags: z
      .array(z.string().trim().min(1).max(30))
      .max(20)
      .refine((tags) => new Set(tags).size === tags.length)
      .optional(),
    verified: z.literal(true).optional(),
    quantity: z.number().int().min(1).max(100000).optional(),
    referencePrice: z.number().nonnegative().max(1000000000).nullable().optional(),
    productImages: files.optional(),
    documents,
    photoKinds,
    parameters: notes.optional(),
    factoryEndorsement: notes.optional(),
    qualifications: files.optional(),
    capacity: notes.optional(),
    notes: notes.optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== 'version'))
  .refine((value) => (value.carrier === undefined) === (value.trackingNumber === undefined));
const flowAction = z.strictObject({
  skip: z.literal(true).optional(),
  returnNodeKeys: z.array(id).min(1).max(5).optional(),
  sampleId: id,
  nodeKey: id,
  formVersionId: id.optional(),
  taskId: id.optional(),
  formRevision: z.number().int().nonnegative().optional(),
  actionType: z.enum(['submit', 'approve', 'reject', 'supplement', 'update']),
  expectedVersion: z.number().int().positive(),
  payload: z.record(z.string(), z.unknown()).default({}),
  comment: z.string().trim().max(1000).optional(),
});
const flowAttachment = z.strictObject({
  sampleId: id,
  nodeKey: id,
  fieldKey: id,
  expectedVersion: z.number().int().positive().optional(),
  payload: z.record(z.string(), z.unknown()).optional(),
  fileName: z.string().regex(/^[^/\\\x00-\x1f]{1,160}$/),
  contentBase64: z
    .string()
    .min(4)
    .max(2796204)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/),
});
const transfer = z
  .strictObject({
    fromUserId: id,
    toUserId: id,
    samples: z.array(revision.extend({ id })).min(1).max(200),
  })
  .refine(
    (v) =>
      v.fromUserId !== v.toUserId &&
      new Set(v.samples.map((row) => row.id)).size === v.samples.length,
  );

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new AuthError(errorCode.invalidArgument, '样品字段无效', 400);
  return parsed.data;
}

@ApiTags('Samples')
@Controller('samples')
class SampleController {
  constructor(
    @Inject(StageTwoService) private readonly service: StageTwoService,
    @Inject(SampleWorkflowService) private readonly workflow: SampleWorkflowService,
  ) {}

  @Get() list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.list', parse(listing, query));
  }
  @Get('pool') pool(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.pool', parse(listing, query));
  }
  @Get('quick') quick(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.quick', parse(z.strictObject({ code: id }), query));
  }
  @Get(':id/units')
  units(@Req() req: AuthRequest, @Param('id') target: string, @Query('shelfId') shelf: string) {
    return this.service.run(req, 'samples.detail', {
      id: parse(id, target),
      fromShelfId: parse(id, shelf),
    });
  }
  @Get(':id/workspace') workspace(@Req() req: AuthRequest, @Param('id') target: string) {
    return this.service.run(req, 'samples.detail', { id: parse(id, target), workspace: 'true' });
  }
  @Get(':id/dossier-file')
  dossierFile(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Query('key') key: string,
    @Res() res: Response,
  ) {
    return this.workflow.dossierFile(req, parse(id, target), key, res);
  }
  @Post(':id/dossier')
  dossier(@Req() req: AuthRequest, @Param('id') target: string, @Body() input: unknown) {
    return this.workflow.dossier(req, target === '_' ? '_' : parse(id, target), input);
  }
  @Get(':id/workflow') currentWorkflow(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Query('nodeKey') nodeKey?: string,
    @Query('overview') overview?: string,
    @Query('stageKey') stageKey?: string,
    @Query('historyPage') page?: string,
  ) {
    return this.workflow.current(
      req,
      parse(id, target),
      parse(id.optional(), nodeKey),
      undefined,
      overview === '1'
        ? { stageKey: parse(id.optional(), stageKey), historyPage: parse(historyPage, page) }
        : undefined,
    );
  }
  @Get(':id/workflow/attachment')
  async downloadStage(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Query('stageKey') stageKey: string,
    @Query('historyPage') page: string | undefined,
    @Query('key') key: unknown,
    @Res() res: Response,
  ) {
    return this.workflow.downloadStage(
      req,
      parse(id, target),
      parse(id, stageKey),
      parse(z.string().startsWith('cloud://').max(2048), key),
      parse(historyPage, page),
      res,
    );
  }
  @Post(':id/workflow/preview')
  previewWorkflow(@Req() req: AuthRequest, @Param('id') target: string, @Body() input: unknown) {
    const action = parse(flowAction, input);
    if (action.sampleId !== target)
      throw new AuthError(errorCode.invalidArgument, '样品标识不匹配', 400);
    return this.workflow.current(req, target, action.nodeKey, action);
  }
  @Post(':id/workflow/attachments')
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  uploadWorkflow(@Req() req: AuthRequest, @Param('id') target: string, @Body() input: unknown) {
    const attachment = parse(flowAttachment, input);
    if (attachment.sampleId !== target)
      throw new AuthError(errorCode.invalidArgument, '样品标识不匹配', 400);
    return this.workflow.upload(req, attachment);
  }
  @Post(':id/workflow')
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  executeWorkflow(@Req() req: AuthRequest, @Param('id') target: string, @Body() input: unknown) {
    const action = parse(flowAction, input);
    if (action.sampleId !== target)
      throw new AuthError(errorCode.invalidArgument, '样品标识不匹配', 400);
    return this.workflow.execute(req, action);
  }
  @Get(':id') detail(@Req() req: AuthRequest, @Param('id') target: string) {
    return this.service.run(req, 'samples.detail', { id: parse(id, target) });
  }
  @Post() submit(@Req() req: AuthRequest, @Body() input: unknown) {
    return this.service.run(req, 'samples.create', parse(sample, input));
  }
  @Patch(':id')
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  update(@Req() req: AuthRequest, @Param('id') target: string, @Body() input: unknown) {
    return this.service.run(req, 'samples.update', {
      id: parse(id, target),
      ...parse(update, input),
    });
  }
  @Patch(':id/supplement') supplement(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Body() input: unknown,
  ) {
    return this.service.run(req, 'samples.supplement', {
      id: parse(id, target),
      ...parse(revision.extend(freight.shape), input),
    });
  }
  @Post(':id/archive') archive(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Body() input: unknown,
  ) {
    return this.service.run(req, 'samples.archive', {
      id: parse(id, target),
      ...parse(revision.extend({ reason: shortText.optional() }), input),
    });
  }
  @Post(':id/restart') restart(
    @Req() req: AuthRequest,
    @Param('id') target: string,
    @Body() input: unknown,
  ) {
    return this.service.run(req, 'samples.restart', {
      id: parse(id, target),
      ...parse(revision, input),
    });
  }
  @Post('reassign') reassign(@Req() req: AuthRequest, @Body() input: unknown) {
    return this.service.run(req, 'samples.reassign', parse(transfer, input));
  }
}
@Module({
  imports: [UploadModule],
  controllers: [SampleController],
  providers: [SampleWorkflowService],
  exports: [SampleWorkflowService],
})
export class SampleModule {}
