import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { AuthContext } from './auth.ts';
import { accessFromRows } from './rbac-access.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

const operations: Record<string, string> = {
  issueWebLogin: 'issue',
  webLogin: 'exchange',
  'auth.refresh': 'refresh',
  'auth.webProfile': 'profile',
  webLogout: 'logout',
};

export function supportsSharedWebSession(env: string, action: string, client: AuthContext['client']) {
  return env === targetEnvironment && Object.hasOwn(operations, action) &&
    (action === 'issueWebLogin' ? client === 'miniprogram' : client === 'web');
}

const actor = z.object({
  user: z.object({ id: z.string(), name: z.string(), dept_id: z.string().nullable() }),
  access: z.array(z.object({
    id: z.string(), name: z.string(), role_id: z.string(), type: z.string(),
    parent_id: z.string().nullable(), client_scope: z.string(),
  })).min(1),
  expires_in: z.number().int().positive(),
  refresh_expires_in: z.number().int().positive(),
});
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');

export async function sharedWebSession(
  action: string, ctx: AuthContext, workspace: string, apiKey: string | undefined, request: typeof fetch = fetch,
) {
  if (!supportsSharedWebSession(targetEnvironment, action, ctx.client)) return failure('FORBIDDEN');
  if (!apiKey) return failure('AUTH_SETUP');
  const operation = operations[action];
  const presented = operation === 'refresh' ? ctx.refreshToken : ctx.accessToken;
  if (!presented || !/^[a-f0-9]{64}$/.test(presented)) {
    return operation === 'logout' ? { ok: true as const, data: {} } : failure('UNAUTHORIZED');
  }
  if (operation === 'issue' && (!ctx.openId || !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId))) return failure('UNAUTHORIZED');
  const issueTokens = operation === 'exchange' || operation === 'refresh';
  const access = issueTokens || operation === 'issue' ? token() : undefined;
  const refresh = issueTokens ? token() : undefined;
  const reply = await sharedRpc('senche_web_session_v1', {
    workspace, operation, presented_hash: digest(presented),
    identity_hash: operation === 'issue' && ctx.openId ? digest(ctx.openId) : null,
    new_access_hash: access ? digest(access) : null, new_refresh_hash: refresh ? digest(refresh) : null,
  }, apiKey, request);
  if (!reply.ok) return reply;
  if (operation === 'logout' || operation === 'issue') {
    if (!z.object({}).strict().safeParse(reply.body).success) return failure('UNAVAILABLE');
    return { ok: true as const, data: operation === 'issue' ? { token: access, expires_in: 60 } : {} };
  }
  const parsed = actor.safeParse(reply.body);
  if (!parsed.success) return failure('UNAVAILABLE');
  const { user } = parsed.data;
  const { permissions, menus, roleIds } = accessFromRows(parsed.data.access);
  if (operation === 'profile') return { ok: true as const, data: {
    user: { id: user.id, name: user.name, active: true, role: roleIds[0] }, permissions,
    workspace: { id: workspace, memberId: user.id, accountId: user.id },
  } };
  return { ok: true as const, data: {
    access_token: access, refresh_token: refresh, expires_in: parsed.data.expires_in,
    refresh_expires_in: parsed.data.refresh_expires_in, user, permissions, menus,
  } };
}
