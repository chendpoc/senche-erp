import { errorCode, sessionCookie } from '@senche/constants';
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { createHash } from 'node:crypto';
import { AuthError, authenticate } from '@senche/warehouse/postgres/auth';
import { transaction, type TransactionContext } from '@senche/warehouse/postgres/database';
import { assertDatabaseWorkspace } from '@senche/warehouse/postgres/workspace';
import { sharedAuth } from './shared-auth.js';
import type { Runtime } from './runtime.js';

export const Public = () => SetMetadata('public-auth-endpoint', true);
type Client = 'web' | 'miniprogram';
type Principal = Awaited<ReturnType<typeof authenticate>> & {
  clientScope: Client;
  user: { id: string; name: string; dept_id: string | null };
};
export interface AuthRequest extends Request {
  auth: { client: Client; accessToken: string };
  principal: Principal;
}
export const revoked = () => new AuthError(errorCode.sessionRevoked, '登录已失效，请重新登录', 401);
export function cookie(req: Request, name: string) {
  const matches = (req.headers.cookie ?? '')
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.split('=')[0] === name);
  if (matches.length !== 1) return undefined;
  const value = matches[0].slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(value) ? value : undefined;
}
export function requireOrigin(req: Request, rt: Runtime) {
  if (req.headers.origin !== rt.origin)
    throw new AuthError(errorCode.forbidden, '网页请求来源不匹配', 403);
}
export async function ticketIdentity(tx: TransactionContext, token: string, refresh = false) {
  const field = refresh ? 'refresh_digest' : 'token_digest';
  const result = await tx.query<{ identity_digest: string }>(
    'SELECT identity_digest FROM sys_user_access_token WHERE ' +
      field +
      "=$1 AND client_scope='miniprogram' AND revoked_at IS NULL AND deleted_at IS NULL FOR SHARE",
    [createHash('sha256').update(token).digest('hex')],
  );
  if (!result.rows[0]?.identity_digest) throw revoked();
  return result.rows[0].identity_digest;
}
export async function validatePrincipal(
  tx: TransactionContext,
  req: AuthRequest,
): Promise<Principal> {
  const { client, accessToken } = req.auth;
  try {
    const identity = client === 'miniprogram' ? await ticketIdentity(tx, accessToken) : undefined;
    const principal = await authenticate(tx, accessToken, client, identity);
    const user = await tx.query<{ id: string; name: string; dept_id: string | null }>(
      'SELECT id,name,dept_id FROM sys_user WHERE id=$1',
      [principal.userId],
    );
    return { ...principal, user: user.rows[0], clientScope: client };
  } catch (e) {
    if (e instanceof AuthError && e.status === 401) throw revoked();
    throw e;
  }
}
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject('SENCHE_RUNTIME') private readonly rt: Runtime,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}
  async canActivate(context: ExecutionContext) {
    if (
      this.reflector.getAllAndOverride('public-auth-endpoint', [
        context.getHandler(),
        context.getClass(),
      ])
    )
      return true;
    const req = context.switchToHttp().getRequest<AuthRequest>();
    const bearer = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/i)?.[1];
    const web = cookie(req, sessionCookie.access);
    if (!!bearer === !!web || (req.headers.authorization && !bearer)) throw revoked();
    req.auth = { client: bearer ? 'miniprogram' : 'web', accessToken: (bearer ?? web)! };
    if (web && !['HEAD', 'GET'].includes(req.method)) requireOrigin(req, this.rt);
    req.principal = this.rt.shared
      ? await sharedAuth(this.rt, 'profile', {
          client: req.auth.client,
          token: req.auth.accessToken,
        })
      : await transaction(this.rt.pool, async (tx) => {
          await assertDatabaseWorkspace(tx, this.rt.workspace);
          return validatePrincipal(tx, req);
        });
    return true;
  }
}
