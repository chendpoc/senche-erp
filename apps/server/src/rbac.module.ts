import { permissionCode, httpHeader } from '@senche/constants';
import { normalizeListQuery } from '@senche/utils';
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiParam, ApiQuery, ApiTags } from '@nestjs/swagger';
import { transaction } from '@senche/warehouse/postgres/database';
import { dispatchRbac, denied, invalid } from '@senche/warehouse/postgres/rbac';
import { assertDatabaseWorkspace } from '@senche/warehouse/postgres/workspace';
import { AuthError } from '@senche/warehouse/postgres/auth';
import { sharedAllowlist } from './shared-admin.js';
import { sharedRbac } from './shared-rbac.module.js';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import { EntityBody, GovernanceBody, ListQuery } from './rbac-openapi.js';
import { DataScopeProvider } from './rbac-scope.js';
import { idempotentWrite } from './store.js';

const resources = {
  departments: permissionCode.sysUserManage,
  users: permissionCode.sysUserManage,
  roles: permissionCode.sysRoleManage,
  menus: permissionCode.sysMenuManage,
} as const;
type Resource = keyof typeof resources;
function resource(value: string): Resource {
  if (!Object.hasOwn(resources, value)) invalid();
  return value as Resource;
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
  return normalizeListQuery(record(query), 'active');
}

const menuType = { M: 'directory', C: 'menu', F: 'action' } as const;
function menuInput(r: Resource, value: unknown) {
  const fields = record(value);
  if (r !== 'menus' || fields.type === undefined) return fields;
  if (typeof fields.type !== 'string' || !Object.hasOwn(menuType, fields.type)) invalid();
  return { ...fields, type: menuType[fields.type as keyof typeof menuType] };
}
function menuList(value: unknown) {
  const page = record(value);
  if (!Array.isArray(page.rows)) throw new Error('Invalid menu page');
  return {
    ...page,
    rows: page.rows.map((v: unknown) => {
      const row = record(v);
      const type = Object.entries(menuType).find(([, internal]) => internal === row.type)?.[0];
      if (!type) throw new Error('Invalid persisted menu type');
      return { ...row, type };
    }),
  };
}

@Injectable()
export class GovernanceService {
  constructor(@Inject('SENCHE_RUNTIME') private readonly runtime: Runtime) {}
  async dispatch(
    req: AuthRequest,
    entity: Resource | 'allowlist',
    op: string,
    input: unknown,
    key?: string,
  ) {
    const action = entity === 'allowlist' ? 'allowlist.' + op : 'rbac.' + entity + '.' + op;
    const read = op === 'list' || op === 'options';
    const permission =
      entity === 'allowlist'
        ? op === 'list'
          ? permissionCode.mpAllowlistView
          : permissionCode.mpAllowlistManage
        : resources[entity];
    if (this.runtime.shared) {
      if (
        req.auth?.client !== 'web' ||
        !req.auth.accessToken ||
        !req.principal?.permissions.includes(permission)
      )
        denied();
      const { apiKey, request } = this.runtime.shared;
      const result =
        entity === 'allowlist'
          ? await sharedAllowlist(
              action,
              input,
              req.auth.accessToken,
              this.runtime.workspace,
              this.runtime.phoneSecret,
              apiKey,
              key,
              request,
            )
          : await sharedRbac(
              entity,
              op,
              input,
              req.auth.accessToken,
              this.runtime.workspace,
              this.runtime.phoneSecret,
              apiKey,
              key,
              request,
            );
      if (!result.ok) throw new AuthError(result.code, result.message, result.status);
      return {
        ok: true,
        data: entity === 'menus' && op === 'list' ? menuList(result.data) : result.data,
      };
    }
    return transaction(this.runtime.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.runtime.workspace);
      // Take the policy lock before actor or receipt locks. This also keeps a
      // replay from racing a permission change and returning a stale response.
      await tx.query(
        read
          ? 'SELECT pg_advisory_xact_lock_shared(78401103)'
          : 'SELECT pg_advisory_xact_lock(78401103)',
      );
      const actor = await validatePrincipal(tx, req);
      if (actor.clientScope !== 'web' || !actor.permissions.includes(permission)) denied();
      const run = () => dispatchRbac(tx, actor, action, input, this.runtime.phoneSecret);
      const data = read
        ? await run()
        : await idempotentWrite(
            tx,
            {
              workspace: this.runtime.workspace,
              actor: actor.userId,
              operation: action,
              key,
              input,
              fingerprintSecret: this.runtime.phoneSecret,
            },
            run,
          );
      return { ok: true, data: entity === 'menus' && op === 'list' ? menuList(data) : data };
    });
  }
}

const WriteKey = () =>
  ApiHeader({
    name: httpHeader.idempotencyKey,
    required: true,
    description: 'Stable key for retries of the same write.',
  });

@ApiTags('RBAC')
@Controller('rbac')
export class RbacController {
  constructor(@Inject(GovernanceService) private readonly governance: GovernanceService) {}

  @Get('roles/options')
  @ApiQuery({ name: 'roleId', required: false, type: String })
  roleOptions(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.governance.dispatch(req, 'roles', 'options', query);
  }
  @Get(':resource')
  @ListQuery()
  @ApiParam({ name: 'resource', enum: Object.keys(resources) })
  list(@Req() req: AuthRequest, @Param('resource') value: string, @Query() query: unknown) {
    return this.governance.dispatch(req, resource(value), 'list', listing(query));
  }
  @Post(':resource')
  @WriteKey()
  @EntityBody('create')
  @ApiParam({ name: 'resource', enum: Object.keys(resources) })
  create(
    @Req() req: AuthRequest,
    @Param('resource') value: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    const entity = resource(value);
    return this.governance.dispatch(req, entity, 'create', menuInput(entity, body), key);
  }
  @Patch(':resource/:id')
  @WriteKey()
  @EntityBody('update')
  @ApiParam({ name: 'resource', enum: Object.keys(resources) })
  update(
    @Req() req: AuthRequest,
    @Param('resource') value: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    const entity = resource(value);
    return this.governance.dispatch(
      req,
      entity,
      'update',
      identified(id, menuInput(entity, body)),
      key,
    );
  }
  @Delete(':resource/:id')
  @WriteKey()
  @GovernanceBody('version')
  @ApiParam({ name: 'resource', enum: Object.keys(resources) })
  remove(
    @Req() req: AuthRequest,
    @Param('resource') value: string,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, resource(value), 'delete', identified(id, body), key);
  }
  @Post('users/:id/reset-password')
  @HttpCode(200)
  @WriteKey()
  @GovernanceBody('password')
  resetPassword(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'users', 'resetPassword', identified(id, body), key);
  }
}

@ApiTags('WeChat allowlist')
@Controller('allowlist')
export class AllowlistController {
  constructor(@Inject(GovernanceService) private readonly governance: GovernanceService) {}

  @Get()
  @ListQuery()
  @ApiQuery({ name: 'active', required: false, type: Boolean })
  @ApiQuery({ name: 'search', required: false, type: String })
  list(@Req() req: AuthRequest, @Query() query: unknown) {
    return this.governance.dispatch(req, 'allowlist', 'list', listing(query));
  }
  @Get('options')
  options(@Req() req: AuthRequest) {
    return this.governance.dispatch(req, 'allowlist', 'options', {});
  }
  @Post()
  @WriteKey()
  @GovernanceBody('create')
  create(
    @Req() req: AuthRequest,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'create', record(body), key);
  }
  @Patch(':id')
  @WriteKey()
  @GovernanceBody('update')
  update(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'update', identified(id, body), key);
  }
  @Post('batch-import')
  @HttpCode(200)
  @WriteKey()
  @GovernanceBody('import')
  import(
    @Req() req: AuthRequest,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'batchImport', record(body), key);
  }
  @Post(':id/revoke')
  @HttpCode(200)
  @WriteKey()
  @GovernanceBody('version')
  revoke(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'revoke', identified(id, body), key);
  }
  @Post(':id/unbind-wechat')
  @HttpCode(200)
  @WriteKey()
  @GovernanceBody('version')
  unbind(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'unbindWechat', identified(id, body), key);
  }
  @Post(':id/rebind-phone')
  @HttpCode(200)
  @WriteKey()
  @GovernanceBody('rebind')
  rebind(
    @Req() req: AuthRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers(httpHeader.idempotencyKeyLowercase) key?: string,
  ) {
    return this.governance.dispatch(req, 'allowlist', 'rebindPhone', identified(id, body), key);
  }
}

@Module({
  providers: [GovernanceService, DataScopeProvider],
  controllers: [RbacController],
  exports: [GovernanceService, DataScopeProvider],
})
export class RbacModule {}
@Module({ imports: [RbacModule], controllers: [AllowlistController] })
export class AllowlistModule {}
