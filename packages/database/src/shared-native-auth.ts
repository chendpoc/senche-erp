import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { NativeContext } from './native-auth.ts';
import { memberJoinInput, invitationDigest, nativeIdentityDigest } from './native-auth.ts';
import { accessFromRows } from './rbac-access.ts';
import { failure, sharedRpc } from './shared-rpc.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const principal = z.object({
  user: z.object({ id: z.string(), name: z.string(), dept_id: z.string().nullable() }),
  access: z.array(z.object({
    id: z.string(), name: z.string(), type: z.string(), parent_id: z.string().nullable(),
    client_scope: z.string(), role_id: z.string(),
  })).min(1),
  identity: z.string().regex(/^[a-f0-9]{64}$/),
});

export async function sharedNativeAuth(
  action: string,
  args: unknown[],
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  request: typeof fetch = fetch,
) {
  if (ctx.client !== 'miniprogram' || !ctx.appId || !/^wx[A-Za-z0-9]{16,32}$/.test(ctx.appId) ||
    !ctx.openId || !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId)) return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  const operation = action === 'auth.mpSession' ? 'session' : action === 'auth.inviteRedeem' ? 'redeem' : action === 'issueWebLogin' ? 'issue' : '';
  if (!operation) return failure('INVALID_INPUT');
  const code = operation === 'issue' ? randomBytes(32).toString('hex') : args[0];
  const join = operation === 'redeem' && memberJoinInput(ctx, code);
  if (!join && ['redeem', 'issue'].includes(operation) && (typeof code !== 'string' || !/^[A-Za-z0-9_-]{20,128}$/.test(code))) return failure('INVALID_INPUT');
  const reply = join
    ? await sharedRpc('senche_member_join_v1', { workspace, input: join }, apiKey, request)
    : await sharedRpc('senche_native_auth_v1', {
    workspace,
    operation,
    app_id: ctx.appId,
    identity_hash: nativeIdentityDigest(ctx.appId, ctx.openId),
    union_hash: ctx.unionId ? digest(ctx.unionId) : null,
    code_digest: ['redeem', 'issue'].includes(operation) ? invitationDigest(code as string) : null,
  }, apiKey, request);
  if (!reply.ok) return reply;
  const denied = z.object({ denied: z.string() }).safeParse(reply.body);
  if (denied.success) return failure(denied.data.denied as 'INVITE_INVALID');
  const parsed = principal.safeParse(reply.body);
  if (!parsed.success) return failure('UNAVAILABLE');
  return { ok: true as const, data: { user: parsed.data.user, ...accessFromRows(parsed.data.access),
    ...(operation === 'issue' ? { token: code as string, expires_in: 60 } : {}) } };
}

export async function sharedInvitationAdmin(
  operation: 'create' | 'list' | 'revoke' | 'unbind',
  input: Record<string, unknown>,
  accessToken: string,
  workspace: string,
  apiKey: string | undefined,
  request: typeof fetch = fetch,
) {
  if (!apiKey) return failure('AUTH_SETUP');
  if (!/^[a-f0-9]{64}$/.test(accessToken)) return failure('UNAUTHORIZED');
  const fields = { ...input };
  const code = operation === 'create' ? randomBytes(32).toString('base64url') : undefined;
  if (code) {
    fields.id = typeof fields.id === 'string' ? fields.id : randomUUID();
    fields.code_digest = invitationDigest(code);
  }
  const reply = await sharedRpc('senche_invitation_admin_v1', {
    workspace,
    access_hash: digest(accessToken),
    operation,
    input: fields,
  }, apiKey, request);
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  return { ok: true as const, data: code ? { ...reply.body, code } : reply.body };
}

export async function sharedProfile(
  action: string,
  args: unknown[],
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  request: typeof fetch = fetch,
) {
  if (ctx.client !== 'miniprogram' || !ctx.appId || !/^wx[A-Za-z0-9]{16,32}$/.test(ctx.appId) ||
    !ctx.openId || !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId)) return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  if (!['profile.get', 'profile.update'].includes(action)) return failure('INVALID_INPUT');
  const input = action === 'profile.update' ? args[0] ?? {} : {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return failure('INVALID_INPUT');
  const reply = await sharedRpc('senche_profile_v1', {
    workspace,
    app_id: ctx.appId,
    identity_hash: nativeIdentityDigest(ctx.appId, ctx.openId),
    operation: action,
    input,
  }, apiKey, request);
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  return { ok: true as const, data: reply.body };
}
