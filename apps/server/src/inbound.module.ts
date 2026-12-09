import { Body, Controller, Get, HttpCode, Inject, Module, Post, Query, Req } from '@nestjs/common';
import { ApiHeader, ApiTags } from '@nestjs/swagger';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

@ApiTags('Inbound')
@Controller('inbound')
class InboundController {
  constructor(@Inject(StageTwoService) private readonly service:StageTwoService) {}

  @Get('unclaimed')
  pool(@Req() req:AuthRequest,@Query() query:Record<string,unknown>) {
    return this.service.run(req,'inbound.unclaimed',query);
  }

  @Get('receipts')
  batches(@Req() req:AuthRequest,@Query() query:Record<string,unknown>) {
    return this.service.run(req,'inbound.batches',query);
  }

  @Post('receipts') @HttpCode(200) @ApiHeader({name:'X-Idempotency-Key',required:true})
  receive(@Req() req:AuthRequest,@Body() input:Record<string,unknown>) {
    return this.service.run(req,'inbound.receipts',input);
  }

  @Post('claim') @HttpCode(200) @ApiHeader({name:'X-Idempotency-Key',required:true})
  claim(@Req() req:AuthRequest,@Body() input:Record<string,unknown>) {
    return this.service.run(req,'inbound.claim',input);
  }

  @Post('confirm') @HttpCode(200) @ApiHeader({name:'X-Idempotency-Key',required:true})
  confirm(@Req() req:AuthRequest,@Body() input:Record<string,unknown>) {
    return this.service.run(req,'inbound.confirm',input);
  }
}
@Module({controllers:[InboundController]})
export class InboundModule {}
