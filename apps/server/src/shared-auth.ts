import { errorCode } from '@senche/constants';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AuthError, checkPassword, credentials } from '@senche/database/auth';
import { accessFromRows } from '@senche/database/rbac-access';
import { sharedRpc } from '@senche/database/shared-rpc';
import { sharedWebSession } from '@senche/database/shared-web-session';
import type { Runtime } from './runtime.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('hex');
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const client = z.enum(['web', 'miniprogram']);
const credential = z.object({ client, token: secret }).strict();
const actor = z.object({
  user: z.object({ id: z.string(), name: z.string(), dept_id: z.string().nullable() }),
  identity: z.string().nullable(),
  access: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        role_id: z.string(),
        type: z.string(),
        parent_id: z.string().nullable(),
        client_scope: z.string(),
      }),
    )
    .min(1),
  expires_in: z.number().int().positive(),
  refresh_expires_in: z.number().int().positive(),
});
export function profile(body: unknown, clientScope: 'web' | 'miniprogram') {
  const a = actor.parse(body);
  return {
    ...accessFromRows(a.access),
    user: a.user,
    userId: a.user.id,
    deptId: a.user.dept_id,
    identity: a.identity ?? hash('web-principal:' + a.user.id),
    clientScope,
    expiresIn: a.expires_in,
    refreshExpiresIn: a.refresh_expires_in,
  };
}
type Op = 'profile' | 'password' | 'issue' | 'exchange' | 'refresh' | 'logout';
function valid<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AuthError('INVALID_INPUT', '请求字段无效', 400);
  return result.data;
}
export function sharedAuth(
  rt: Runtime,
  op: 'profile',
  input: unknown,
  rateKey?: string,
): Promise<ReturnType<typeof profile>>;
export function sharedAuth(
  rt: Runtime,
  op: Op,
  input: unknown,
  rateKey?: string,
): Promise<Record<string, unknown>>;
export async function sharedAuth(rt: Runtime, op: Op, input: unknown, rateKey?: string) {
  const shared = rt.shared;
  if (!shared) throw new Error('Missing shared gateway');
  async function call(operation: string, fields: Record<string, unknown>) {
    const result = await sharedRpc(
      operation === 'prepare' || operation === 'password'
        ? 'senche_password_login_v1'
        : 'senche_stage_auth_v1',
      { workspace: rt.workspace, operation, input: fields },
      shared!.apiKey,
      shared!.request,
    );
    if (!result.ok) throw new AuthError(result.code, result.message, result.status);
    return result.body;
  }
  if (op === 'exchange') {
    const result = await sharedWebSession(
      'webLogin',
      { client: 'web', accessToken: valid(z.object({ code: secret }).strict(), input).code },
      rt.workspace,
      shared.apiKey,
      shared.request,
    );
    if ('code' in result) throw new AuthError(result.code, result.message, result.status);
    return result.data;
  }
  if (op === 'password') {
    const prepared = await checkPassword(
      valid(credentials, input),
      {
        rateKey,
        phoneSecret: rt.phoneSecret,
        authCache: rt.authCache,
      },
      (fields) => call('prepare', fields),
    );
    return issue('password', 'web', prepared);
  }
  const c = valid(credential, input);
  if (op === 'profile')
    return profile(await call(op, { client: c.client, access: hash(c.token) }), c.client);
  if (op === 'refresh') return issue('refresh', c.client, { previous: hash(c.token) });
  if (op === 'issue') {
    if (c.client !== 'miniprogram') throw new AuthError(errorCode.forbidden, '须从小程序领取', 403);
    const code = token();
    await call(op, { access: hash(c.token), code: hash(code) });
    return { token: code, expires_in: 60 };
  }
  if (op === 'logout') {
    if (c.client !== 'web') throw new AuthError(errorCode.forbidden, '仅支持 Web 会话退出', 403);
    const result = await sharedWebSession(
      'webLogout',
      { client: 'web', accessToken: c.token },
      rt.workspace,
      shared.apiKey,
      shared.request,
    );
    if ('code' in result) throw new AuthError(result.code, result.message, result.status);
    return {};
  }
  throw new AuthError('INVALID_INPUT', '请求字段无效', 400);
  async function issue(
    operation: string,
    scope: 'web' | 'miniprogram',
    fields: Record<string, unknown>,
  ) {
    const access = token(),
      refresh = token();
    const p = profile(
      await call(operation, {
        ...fields,
        client: scope,
        access: hash(access),
        refresh: hash(refresh),
      }),
      scope,
    );
    return {
      access_token: access,
      refresh_token: refresh,
      expires_in: p.expiresIn,
      refresh_expires_in: p.refreshExpiresIn,
      user: p.user,
      permissions: p.permissions,
      menus: p.menus,
      roleIds: p.roleIds,
    };
  }
}
