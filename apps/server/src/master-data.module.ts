import { errorCode, httpHeader } from '@senche/constants';
import { normalizeListQuery } from '@senche/utils';
import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiParam, ApiTags } from '@nestjs/swagger';
import { AuthError } from '@senche/database/auth';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoModule, StageTwoService } from './stage-two.service.js';

const entities = { categories: 'categories', shelves: 'shelves', suppliers: 'suppliers' } as const;
type Entity = keyof typeof entities;
function invalid(): never {
  throw new AuthError(errorCode.invalidArgument, '请求字段无效', 400);
}
function entity(value: string): Entity {
  if (!Object.hasOwn(entities, value)) invalid();
  return value as Entity;
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}
function identified(id: string, value: unknown) {
  const fields = record(value);
  if (Object.hasOwn(fields, 'id') && fields.id !== id) invalid();
  return { ...fields, id };
}
function listing(query: unknown) {
  return normalizeListQuery(record(query), 'enabled');
}

const WriteKey = () =>
  ApiHeader({
    name: httpHeader.idempotencyKey,
    required: true,
    description: 'Stable key for retries of the same write.',
  });
const EntityParam = () => ApiParam({ name: 'entity', enum: Object.keys(entities) });

@ApiTags('Master data')
@Controller('master')
class MasterDataController {
  constructor(private readonly stage: StageTwoService) {}

  @Get(':entity/lookup')
  @EntityParam()
  lookup(@Req() req: AuthRequest, @Param('entity') value: string, @Query() query: unknown) {
    return this.stage.run(req, 'master.' + entity(value) + '.lookup', record(query));
  }
  @Get(':entity')
  @EntityParam()
  list(@Req() req: AuthRequest, @Param('entity') value: string, @Query() query: unknown) {
    return this.stage.run(req, 'master.' + entity(value) + '.list', listing(query));
  }
  @Get(':entity/:id')
  @EntityParam()
  get(@Req() req: AuthRequest, @Param('entity') value: string, @Param('id') id: string) {
    return this.stage.run(req, 'master.' + entity(value) + '.get', { id });
  }
  @Post('suppliers/:id/review')
  @WriteKey()
  review(@Req() req: AuthRequest, @Param('id') id: string, @Body() body: unknown) {
    return this.stage.run(req, 'master.suppliers.review', identified(id, body));
  }
  @Post(':entity')
  @EntityParam()
  @WriteKey()
  create(@Req() req: AuthRequest, @Param('entity') value: string, @Body() body: unknown) {
    return this.stage.run(req, 'master.' + entity(value) + '.create', record(body));
  }
  @Patch(':entity/:id')
  @EntityParam()
  @WriteKey()
  update(
    @Req() req: AuthRequest,
    @Param('entity') value: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.stage.run(req, 'master.' + entity(value) + '.update', identified(id, body));
  }
  @Delete(':entity/:id')
  @EntityParam()
  @WriteKey()
  remove(
    @Req() req: AuthRequest,
    @Param('entity') value: string,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.stage.run(req, 'master.' + entity(value) + '.delete', identified(id, body));
  }
}

@Module({ imports: [StageTwoModule], controllers: [MasterDataController] })
export class MasterDataModule {}
