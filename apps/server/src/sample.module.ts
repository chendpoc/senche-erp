import { errorCode, deliveryMode, httpHeader } from '@senche/constants';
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
} from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { AuthError } from '@senche/database/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

const id = z.string().trim().min(1).max(160);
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
  })
  .refine(
    (value) =>
      value.minPrice === undefined ||
      value.maxPrice === undefined ||
      value.minPrice <= value.maxPrice,
  );
const files = z.array(z.string().min(1).max(512)).max(20);
const notes = z.string().trim().max(4000);
const sample = z
  .strictObject({
    name: shortText,
    supplierId: id.optional(),
    categoryId: id.optional(),
    deliveryMode: z.enum([deliveryMode.courier, deliveryMode.onsite]),
    carrier: shortText.optional(),
    trackingNumber: shortText.optional(),
    material: z.strictObject({
      quantity: z.number().int().min(1).max(100000),
      referencePrice: z.number().nonnegative().max(1000000000).optional(),
      productImages: files.optional(),
      parameters: notes.optional(),
      factoryEndorsement: notes.optional(),
      qualifications: files.optional(),
      capacity: notes.optional(),
      notes: notes.optional(),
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
    parameters: notes.optional(),
    factoryEndorsement: notes.optional(),
    qualifications: files.optional(),
    capacity: notes.optional(),
    notes: notes.optional(),
  })
  .refine((value) => Object.keys(value).some((key) => key !== 'version'))
  .refine((value) => (value.carrier === undefined) === (value.trackingNumber === undefined));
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
  constructor(@Inject(StageTwoService) private readonly service: StageTwoService) {}

  @Get() list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.list', parse(listing, query));
  }
  @Get('pool') pool(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.pool', parse(listing, query));
  }
  @Get('quick') quick(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.service.run(req, 'samples.quick', parse(z.strictObject({ code: id }), query));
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
      ...parse(revision, input),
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
@Module({ controllers: [SampleController] })
export class SampleModule {}
