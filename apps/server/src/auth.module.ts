import { sessionCookie } from '@senche/constants';
import {
  Body,
  Param,
  Query,
  Controller,
  Get,
  HttpCode,
  Inject,
  Module,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuthError, dispatchAuth, type AuthContext } from '@senche/database/auth';
import { transaction, type TransactionContext } from '@senche/database/database';
import { assertDatabaseWorkspace } from '@senche/database/workspace';
import {
  AuthGuard,
  type AuthRequest,
  cookie,
  requireOrigin,
  revoked,
  Public,
} from './auth.guard.js';
import { joinWithInvite, manageInvite } from './member-invites.js';
import { sharedAuth } from './shared-auth.js';
import type { Runtime } from './runtime.js';

const token = z.string().regex(/^[a-f0-9]{64}$/);
const sessionSeconds = z.number().int().positive();
const invalid = () => new AuthError('INVALID_INPUT', '请求字段无效', 400);
function body<T>(schema: z.ZodType<T>, input: unknown): T {
  const value = schema.safeParse(input);
  if (!value.success) throw invalid();
  return value.data;
}
const cookieOptions = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/api' };
export function webSession(res: Response, data: Record<string, unknown>) {
  const { access_token, refresh_token, ...visible } = data;
  res.cookie(sessionCookie.access, body(token, access_token), {
    ...cookieOptions,
    maxAge: body(sessionSeconds, visible.expires_in) * 1000,
  });
  res.cookie(sessionCookie.refresh, body(token, refresh_token), {
    ...cookieOptions,
    maxAge: body(sessionSeconds, visible.refresh_expires_in) * 1000,
  });
  return { ok: true, data: visible };
}
const fields = (...names: string[]) =>
  ApiBody({
    schema: {
      type: 'object',
      additionalProperties: false,
      required: names,
      properties: Object.fromEntries(names.map((n) => [n, { type: 'string' }])),
    },
  });
@Controller('auth')
@ApiTags('Authentication')
export class AuthController {
  constructor(@Inject('SENCHE_RUNTIME') private readonly rt: Runtime) {}
  private async local(
    action: string,
    args: unknown[],
    ctx: AuthContext,
    before?: (tx: TransactionContext) => Promise<void>,
  ) {
    const result = await transaction(this.rt.pool, async (tx) => {
      await assertDatabaseWorkspace(tx, this.rt.workspace);
      await before?.(tx);
      return dispatchAuth(tx, action, args, {
        ...ctx,
        phoneSecret: this.rt.phoneSecret,
        authCache: this.rt.authCache,
      });
    });
    if (!result) throw invalid();
    if (!result.ok) throw new AuthError(result.code, result.message, result.status);
    return result.data;
  }
  @Public()
  @Post('captcha')
  @HttpCode(200)
  async captcha(@Req() req: Request) {
    requireOrigin(req, this.rt);
    const rateKey = req.socket.remoteAddress;
    return {
      ok: true,
      data: this.rt.shared
        ? await sharedAuth(this.rt, 'captcha', {}, rateKey)
        : await this.local('auth.captcha', [], { client: 'web', rateKey }),
    };
  }
  @Public()
  @Post('password')
  @HttpCode(200)
  @fields('account', 'password', 'challengeId', 'answer')
  async password(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() input: unknown,
  ) {
    requireOrigin(req, this.rt);
    const rateKey = req.socket.remoteAddress;
    return webSession(
      res,
      this.rt.shared
        ? await sharedAuth(this.rt, 'password', input, rateKey)
        : await this.local('auth.passwordLogin', [input], { client: 'web', rateKey }),
    );
  }
  @Public()
  @Post('exchange')
  @HttpCode(200)
  @fields('code')
  async exchange(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() input: unknown,
  ) {
    requireOrigin(req, this.rt);
    const { code } = body(z.object({ code: token }).strict(), input);
    return webSession(
      res,
      this.rt.shared
        ? await sharedAuth(this.rt, 'exchange', { code })
        : await this.local('webLogin', [code], { client: 'web' }),
    );
  }
  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() value: unknown,
  ) {
    const web = cookie(req, sessionCookie.refresh);
    requireOrigin(req, this.rt);
    const refresh = web ?? body(z.object({ refresh_token: token }).strict(), value).refresh_token;
    const ctx: AuthContext = { client: 'web', refreshToken: refresh };
    try {
      const data = this.rt.shared
        ? await sharedAuth(this.rt, 'refresh', { client: 'web', token: refresh })
        : await this.local('auth.refresh', [{ refresh_token: refresh }], ctx);
      return webSession(res, data);
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) throw revoked();
      throw e;
    }
  }
  @Public()
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    requireOrigin(req, this.rt);
    const access = cookie(req, sessionCookie.access);
    const refresh = cookie(req, sessionCookie.refresh);
    try {
      const presented = access ?? refresh;
      if (presented) {
        if (this.rt.shared)
          await sharedAuth(this.rt, 'logout', { client: 'web', token: presented });
        else
          await this.local('webLogout', [], {
            client: 'web',
            accessToken: presented,
            refreshToken: refresh,
          });
      }
    } finally {
      for (const name of [sessionCookie.access, sessionCookie.refresh])
        res.clearCookie(name, cookieOptions);
    }
    return { ok: true, data: {} };
  }
  @Public()
  @Post('join')
  @HttpCode(200)
  @fields('code', 'account', 'password')
  async join(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() input: unknown,
  ) {
    requireOrigin(req, this.rt);
    return webSession(
      res,
      await joinWithInvite(this.rt, input, req.socket.remoteAddress || 'unavailable'),
    );
  }
  @Get('member-invites')
  listInvites(@Req() req: AuthRequest, @Query('offset') offset = '0') {
    return manageInvite(this.rt, req.auth.accessToken, 'list', {
      offset: body(z.coerce.number().int().nonnegative().max(2147483647), offset),
    });
  }
  @Post('member-invites')
  @HttpCode(200)
  createInvite(@Req() req: AuthRequest, @Body() input: unknown) {
    return manageInvite(this.rt, req.auth.accessToken, 'create', input);
  }
  @Post('member-invites/:id/revoke')
  @HttpCode(200)
  revokeInvite(@Req() req: AuthRequest, @Param('id') id: string) {
    return manageInvite(this.rt, req.auth.accessToken, 'revoke', { id: body(z.uuid(), id) });
  }
  @Get('me')
  me(@Req() req: AuthRequest) {
    const { userId, deptId, permissions, menus, roleIds, clientScope, user } = req.principal;
    return { ok: true, data: { userId, deptId, permissions, menus, roleIds, clientScope, user } };
  }
}
@Module({ controllers: [AuthController], providers: [{ provide: APP_GUARD, useClass: AuthGuard }] })
export class AuthModule {}
