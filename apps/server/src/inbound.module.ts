import { actionName, httpHeader } from '@senche/constants';
import { Body, Controller, Get, HttpCode, Inject, Module, Post, Query, Req } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

@ApiTags('Inbound')
@Controller('inbound')
class InboundController {
  constructor(@Inject(StageTwoService) private readonly service: StageTwoService) {}

  @Get('unclaimed')
  pool(@Req() req: AuthRequest, @Query() query: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundUnclaimed, query);
  }

  @Get('receipts')
  batches(@Req() req: AuthRequest, @Query() query: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundBatches, query);
  }

  @Post('receipts')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  receive(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundReceipts, input);
  }

  @Post('claim')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  claim(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundClaim, input);
  }

  @Post('assign-shelf')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  assignShelf(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundAssignShelf, input);
  }

  @Post('submit-review')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  submitReview(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundSubmitReview, input);
  }

  @Post('inspect')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  inspect(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundInspect, input);
  }

  @Get('premeeting')
  premeeting(@Req() req: AuthRequest, @Query() query: Record<string, unknown>) {
    return this.service.run(req, 'inbound.premeeting.list', query);
  }

  @Post('premeeting')
  @HttpCode(200)
  submitPremeeting(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, 'inbound.premeeting.submit', input);
  }

  @Get('preparation')
  preparation(@Req() req: AuthRequest, @Query() input: Record<string, unknown>) {
    return this.service.run(req, 'inbound.preparation.list', input);
  }

  @Post('preparation')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  savePreparation(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, 'inbound.preparation.save', input);
  }

  @Post('confirm')
  @HttpCode(200)
  @ApiHeader({ name: httpHeader.idempotencyKey, required: true })
  confirm(@Req() req: AuthRequest, @Body() input: Record<string, unknown>) {
    return this.service.run(req, actionName.inboundConfirm, input);
  }
}
@Module({ controllers: [InboundController] })
export class InboundModule {}
