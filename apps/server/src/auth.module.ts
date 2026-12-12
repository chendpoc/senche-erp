import { errorCode, sessionCookie } from '@senche/constants';
import { Body, Controller, Get, HttpCode, Inject, Module, Post, Req, Res } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuthError, dispatchAuth, type AuthContext } from '@senche/warehouse/postgres/auth';
import { verifyBridgeAssertion } from '@senche/warehouse/postgres/bridge';
import { transaction, type TransactionContext } from '@senche/warehouse/postgres/database';
import { assertDatabaseWorkspace } from '@senche/warehouse/postgres/workspace';
import {
  AuthGuard,
  type AuthRequest,
  cookie,
  requireOrigin,
  revoked,
  ticketIdentity,
  Public,
} from './auth.guard.js';
import { consumeBridgeJti } from './store.js';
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
  @Post('wechat')
  @HttpCode(200)
  @fields('assertion')
  async wechat(@Body() input: unknown) {
    const { assertion } = body(z.object({ assertion: z.string().max(2048) }).strict(), input);
    if (this.rt.shared)
      return { ok: true, data: await sharedAuth(this.rt, 'wechat', { assertion }) };
    let proof;
    try {
      proof = verifyBridgeAssertion(assertion, this.rt.appid, this.rt.signingKey);
    } catch {
      throw new AuthError('UNAUTHORIZED', '微信凭证无效');
    }
    const bind = proof.operation === 'bind';
    const data = await this.local(
      bind ? 'auth.mpBindPhone' : 'auth.mpSession',
      bind ? [{ code: 'verified' }] : [],
      {
        client: 'miniprogram',
        openId: proof.openid,
        unionId: proof.unionid,
        getPhoneNumber: async () => ({
          countryCode: '86',
          purePhoneNumber: proof.phone_e164!.slice(3),
        }),
      },
      async (tx) => {
        await consumeBridgeJti(tx, proof.jti, proof.iat, proof.exp);
      },
    );
    return { ok: true, data };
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
  @Post('web-code')
  @HttpCode(200)
  async issue(@Req() req: AuthRequest) {
    if (req.auth.client !== 'miniprogram')
      throw new AuthError(errorCode.forbidden, '须从小程序领取', 403);
    const ctx: AuthContext = { ...req.auth };
    return {
      ok: true,
      data: this.rt.shared
        ? await sharedAuth(this.rt, 'issue', { client: 'miniprogram', token: req.auth.accessToken })
        : await this.local('issueWebLogin', [], ctx, async (tx) => {
            ctx.sessionIdentityDigest = await ticketIdentity(tx, req.auth.accessToken);
          }),
    };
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
    if (web) requireOrigin(req, this.rt);
    const refresh = web ?? body(z.object({ refresh_token: token }).strict(), value).refresh_token;
    const client = web ? 'web' : 'miniprogram';
    const ctx: AuthContext = { client, refreshToken: refresh };
    try {
      const data = this.rt.shared
        ? await sharedAuth(this.rt, 'refresh', { client, token: refresh })
        : await this.local('auth.refresh', [{ refresh_token: refresh }], ctx, async (tx) => {
            if (!web) ctx.sessionIdentityDigest = await ticketIdentity(tx, refresh, true);
          });
      return web ? webSession(res, data) : { ok: true, data };
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) throw revoked();
      throw e;
    }
  }
  @Post('logout')
  @HttpCode(200)
  async logout(@Req() req: AuthRequest, @Res({ passthrough: true }) res: Response) {
    if (this.rt.shared)
      await sharedAuth(this.rt, 'logout', { client: req.auth.client, token: req.auth.accessToken });
    else if (req.auth.client === 'web') await this.local('webLogout', [], req.auth);
    else
      await transaction(this.rt.pool, async (tx) => {
        await assertDatabaseWorkspace(tx, this.rt.workspace);
        const { createHash } = await import('node:crypto');
        await tx.query(
          "UPDATE sys_user_access_token SET revoked_at=now(),version=version+1 WHERE token_digest=$1 AND client_scope='miniprogram'",
          [createHash('sha256').update(req.auth.accessToken).digest('hex')],
        );
      });
    if (req.auth.client === 'web')
      for (const name of [sessionCookie.access, sessionCookie.refresh])
        res.clearCookie(name, cookieOptions);
    return { ok: true, data: {} };
  }
  @Get('me')
  me(@Req() req: AuthRequest) {
    const { userId, deptId, permissions, menus, roleIds, clientScope, user } = req.principal;
    return { ok: true, data: { userId, deptId, permissions, menus, roleIds, clientScope, user } };
  }
}
@Module({ controllers: [AuthController], providers: [{ provide: APP_GUARD, useClass: AuthGuard }] })
export class AuthModule {}
