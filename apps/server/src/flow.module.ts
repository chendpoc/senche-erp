import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { validateFlowTopology } from '@senche/database/flow-definition';
import { fail, formObject, graphObject, parseForm, versionKey } from '@senche/database/flow-fields';
import { z } from 'zod';
import type { AuthRequest } from './auth.guard.js';
import { StageTwoService } from './stage-two.service.js';

const domain = z.enum(['workflow', 'form']);
const write = z.strictObject({
  id: versionKey,
  expectedVersion: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(128).optional(),
  draft: z.unknown().optional(),
});

@Controller('config/:domain')
class FlowController {
  constructor(@Inject(StageTwoService) private readonly stage: StageTwoService) {}

  @Get(':operation')
  read(@Req() req: AuthRequest, @Param() params: Record<string, string>, @Query('id') id?: string) {
    const { operation } = params;
    if (
      !domain.safeParse(params.domain).success ||
      !['list', 'detail', 'get', 'options'].includes(operation) ||
      (['detail', 'get'].includes(operation) && !versionKey.safeParse(id).success)
    )
      return fail('INVALID_ARGUMENT', '配置查询参数无效', 400);
    return this.stage.run(req, 'excel.' + params.domain + '.' + operation, id ? { id } : {});
  }

  @Post(':operation')
  @HttpCode(200)
  async change(
    @Req() req: AuthRequest,
    @Param() params: Record<string, string>,
    @Body() input: unknown,
  ) {
    const { operation } = params;
    const parsed = write.safeParse(input);
    if (
      !domain.safeParse(params.domain).success ||
      !['save', 'publish', 'archive'].includes(operation) ||
      !parsed.success ||
      (operation === 'save' && !parsed.data.name)
    )
      return fail('INVALID_ARGUMENT', '请填写完整的配置名称与标识', 400);
    const body = parsed.data;
    if (operation !== 'archive') {
      const definition = (params.domain === 'form' ? formObject : graphObject).safeParse(
        body.draft,
      );
      if (!definition.success)
        return fail(
          'INVALID_ARGUMENT',
          '配置项无效 ' + definition.error.issues[0].path.join('.'),
          400,
        );
      body.draft = definition.data;
      if (operation === 'publish') {
        if ('fields' in definition.data) parseForm(body.draft);
        else {
          const ids = [
            ...new Set(
              definition.data.nodes.flatMap((n) => (n.form_version_id ? [n.form_version_id] : [])),
            ),
          ];
          const { data } = await this.stage.run(req, 'excel.workflow.options', { ids });
          const forms = z.array(z.object({ id: versionKey, snapshot: formObject })).parse(data);
          validateFlowTopology(
            body.draft,
            new Map(forms.map((f) => [f.id, parseForm(f.snapshot)])),
          );
        }
      }
    }
    return this.stage.run(req, 'excel.' + params.domain + '.' + operation, body);
  }
}
@Module({ controllers: [FlowController] })
export class FlowModule {}
