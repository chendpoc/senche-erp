import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AuthError, type AuthContext } from './auth.ts';
import type { TransactionContext } from './database.ts';
import { accessFromRows, type Actor } from './rbac-access.ts';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const codePattern = /^[A-Za-z0-9_-]{20,128}$/;
const status: Record<string, number> = {
  INVITE_REQUIRED: 401,
  INVITE_INVALID: 401,
  INVITE_EXHAUSTED: 409,
  ACCOUNT_EXISTS: 409,
  INVITE_USED: 409,
  INVITE_REVOKED: 409,
  INVITE_EXPIRED: 410,
  IDENTITY_CONFLICT: 409,
  UNAUTHORIZED: 401,
  ACCOUNT_DISABLED: 401,
  FORBIDDEN: 403,
  RATE_LIMIT: 429,
  NOT_FOUND: 404,
  CONFLICT_VERSION_MISMATCH: 409,
  INVALID_INPUT: 400,
  TARGET: 403,
};
const messages: Record<string, string> = {
  INVITE_REQUIRED: '请使用管理员提供的邀请码完成准入',
  INVITE_INVALID: '邀请码无效，请核对后重试',
  INVITE_EXHAUSTED: '邀请码已用完',
  ACCOUNT_EXISTS: '账号已存在，请直接登录',
  INVITE_USED: '邀请码已使用，请联系管理员',
  INVITE_REVOKED: '邀请码已撤销，请联系管理员',
  INVITE_EXPIRED: '邀请码已过期，请联系管理员',
  IDENTITY_CONFLICT: '当前微信或目标账号已绑定其他身份',
  UNAUTHORIZED: '微信身份校验失败',
  ACCOUNT_DISABLED: '账号已停用或移除',
  FORBIDDEN: '没有此操作权限',
  RATE_LIMIT: '尝试次数过多，请稍后重试',
  NOT_FOUND: '记录不存在',
  CONFLICT_VERSION_MISMATCH: '记录已有更新，请刷新重试',
  INVALID_INPUT: '请求字段无效',
  TARGET: '工作区配置不一致',
};

export type NativeContext = AuthContext & { appId?: string };
type Failure = { ok: false; status: number; code: string; message: string; data?: undefined };
type Session = { user: { id: string; name: string; dept_id: string | null }; permissions: string[]; menus: unknown[]; roleIds: string[]; token?: string; expires_in?: number };
type NativeResult = { ok: true; data: Session } | Failure;
type PrincipalRow = {
  user: { id: string; name: string; dept_id: string | null };
  access: { id: string; name: string; type: string; parent_id: string | null; client_scope: string; role_id: string }[];
  identity: string;
};
const principalSchema = z.object({
  user: z.object({ id: z.string(), name: z.string(), dept_id: z.string().nullable() }),
  access: z.array(z.object({
    id: z.string(), name: z.string(), type: z.string(), parent_id: z.string().nullable(),
    client_scope: z.string(), role_id: z.string(),
  })).min(1),
  identity: z.string().regex(/^[a-f0-9]{64}$/),
});

export function nativeIdentityDigest(appId: string, openId: string) {
  return digest(appId + ':' + openId);
}
export function invitationDigest(code: string) {
  return digest(code);
}
export function memberJoinInput(ctx: NativeContext, code: unknown) {
  if (!validContext(ctx) || typeof code !== 'string' || !/^[2-9A-HJ-NP-Z]{12}$/i.test(code)) return undefined;
  const identity = nativeIdentityDigest(ctx.appId, ctx.openId);
  return { client: 'miniprogram', appid: ctx.appId, identity, source: identity,
    union: ctx.unionId ? digest(ctx.unionId) : null, digest: invitationDigest(code.toUpperCase()) };
}
function denied(code: string): Failure {
  return { ok: false, status: status[code] ?? 503, code, message: messages[code] ?? '暂时无法连接仓库，请重试' };
}
function errorCode(error: unknown) {
  const value = error as { code?: string; message?: string };
  return value.message && Object.hasOwn(status, value.message) ? value.message : 'UNAVAILABLE';
}
function session(row: PrincipalRow): Session {
  return { user: row.user, ...accessFromRows(row.access) };
}
function validContext(ctx: NativeContext): ctx is NativeContext & { appId: string; openId: string } {
  return ctx.client === 'miniprogram' && Boolean(ctx.appId && /^wx[A-Za-z0-9]{16,32}$/.test(ctx.appId)) &&
    Boolean(ctx.openId && /^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId));
}

async function callPrincipal(tx: TransactionContext, operation: 'session' | 'redeem' | 'issue', ctx: NativeContext, workspace: string, code?: string): Promise<NativeResult> {
  if (!validContext(ctx)) return denied('UNAUTHORIZED');
  const join = operation === 'redeem' && memberJoinInput(ctx, code);
  if (!join && ['redeem', 'issue'].includes(operation) && (typeof code !== 'string' || !codePattern.test(code))) return denied('INVALID_INPUT');
  const identity = nativeIdentityDigest(ctx.appId, ctx.openId);
  const union = ctx.unionId ? digest(ctx.unionId) : null;
  await tx.query('SAVEPOINT native_auth');
  try {
    const result = join
      ? await tx.query<{ payload: unknown }>('SELECT public.senche_member_join_v1($1,$2) AS payload', [workspace, join])
      : operation === 'session'
      ? await tx.query<{ payload: unknown }>('SELECT senche.native_principal_v1($1,$2,$3,$4) AS payload', [workspace, ctx.appId, identity, union])
      : operation === 'redeem'
        ? await tx.query<{ payload: unknown }>('SELECT senche.redeem_invite_v1($1,$2,$3,$4,$5) AS payload', [workspace, ctx.appId, identity, union, invitationDigest(code!)])
        : await tx.query<{ payload: unknown }>('SELECT senche.native_web_code_v1($1,$2,$3,$4) AS payload', [workspace, ctx.appId, identity, digest(code!)]);
    const body = z.object({ denied: z.string().optional() }).passthrough().parse(result.rows[0]?.payload);
    if (body.denied) {
      await tx.query('RELEASE SAVEPOINT native_auth');
      return denied(body.denied);
    }
    const data = session(principalSchema.parse(body));
    await tx.query('RELEASE SAVEPOINT native_auth');
    return { ok: true, data };
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT native_auth');
    await tx.query('RELEASE SAVEPOINT native_auth');
    if (error instanceof z.ZodError) return denied('INVALID_INPUT');
    return denied(errorCode(error));
  }
}

export async function nativeAuth(tx: TransactionContext, action: string, args: unknown[], ctx: NativeContext, workspace: string): Promise<NativeResult> {
  if (action === 'auth.mpSession') return callPrincipal(tx, 'session', ctx, workspace);
  if (action === 'auth.inviteRedeem') return callPrincipal(tx, 'redeem', ctx, workspace, args[0] as string | undefined);
  if (action === 'issueWebLogin') {
    const code = randomBytes(32).toString('hex');
    const result = await callPrincipal(tx, 'issue', ctx, workspace, code);
    return result.ok ? { ...result, data: { ...result.data, token: code, expires_in: 60 } } : result;
  }
  return denied('INVALID_INPUT');
}

export async function authenticateNative(tx: TransactionContext, ctx: NativeContext, workspace: string) {
  const result = await nativeAuth(tx, 'auth.mpSession', [], ctx, workspace);
  if (!result.ok) throw new AuthError(result.code, result.message, result.status);
  const parsed = await tx.query<{ payload: PrincipalRow }>(
    'SELECT senche.native_principal_v1($1,$2,$3,$4) AS payload',
    [workspace, ctx.appId, nativeIdentityDigest(ctx.appId!, ctx.openId!), ctx.unionId ? digest(ctx.unionId) : null],
  );
  const row = principalSchema.parse(parsed.rows[0].payload);
  return {
    userId: row.user.id,
    identity: row.identity,
    deptId: row.user.dept_id,
    ...accessFromRows(row.access),
  };
}

export async function invitationAdmin(
  tx: TransactionContext,
  actor: Actor,
  operation: 'create' | 'list' | 'revoke' | 'unbind',
  input: Record<string, unknown>,
  workspace: string,
) {
  const fields = { ...input };
  const code = operation === 'create' ? randomBytes(32).toString('base64url') : undefined;
  if (code) {
    fields.id = typeof fields.id === 'string' ? fields.id : randomUUID();
    fields.code_digest = invitationDigest(code);
  }
  await tx.query('SAVEPOINT invitation_admin');
  try {
    const result = await tx.query<{ payload: Record<string, unknown> }>(
      'SELECT senche.invitation_admin_v1($1,$2,$3,$4) AS payload',
      [workspace, actor.userId, operation, fields],
    );
    await tx.query('RELEASE SAVEPOINT invitation_admin');
    return code
      ? { ...result.rows[0].payload, code, code_digest: fields.code_digest as string }
      : result.rows[0].payload;
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT invitation_admin');
    await tx.query('RELEASE SAVEPOINT invitation_admin');
    const code = errorCode(error);
    throw new AuthError(code, messages[code] ?? '邀请管理操作失败', status[code] ?? 503);
  }
}
