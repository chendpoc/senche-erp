import { errorCode } from '@senche/constants';
import { AppError } from './actions/app-error.ts';
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { challengeImage } from './auth-captcha.ts';
import { phoneNumberFields } from '@senche/utils/phone';
export { phoneNumberFields } from '@senche/utils/phone';
import type { TransactionContext } from './database.ts';
import { loadAccess } from './rbac-access.ts';

type Client = 'web' | 'miniprogram';
export interface AuthCache {
  attempts(bucket: string, seconds: number): Promise<number>;
  putChallenge(id: string, source: string, digest: string): Promise<void>;
  takeChallenge(id: string, source: string): Promise<string | undefined>;
}
export interface AuthContext {
  authCache?: AuthCache;
  client: Client;
  openId?: string;
  sessionIdentityDigest?: string;
  unionId?: string;
  accessToken?: string;
  refreshToken?: string;
  phoneSecret?: string;
  getPhoneNumber?: (code: string) => Promise<{ countryCode: string | number; purePhoneNumber: string }>;
  rateKey?: string;
}
export class AuthError extends AppError {
  constructor(code: string, message: string, status = 401) {
    super(code, message, status);
  }
}
const deny = (code: string, message: string, status = 401): never => {
  throw new AuthError(code, message, status);
};
const invalid = (): never => deny('UNAUTHORIZED', '登录已失效，请重新登录');
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('hex');
const hex = /^[a-f0-9]{64}$/;
const passwordInput = z.string().min(10).max(128);
const derive = promisify(scrypt);

export async function hashPassword(password: string) {
  if (!passwordInput.safeParse(password).success)
    deny('INVALID_PASSWORD', '密码长度需为 10 至 128 个字符', 400);
  const salt = randomBytes(16).toString('hex');
  const key = (await derive(password, salt, 64)) as Buffer;
  return 'scrypt1$' + salt + '$' + key.toString('hex');
}
export async function verifyPassword(password: string, stored?: string | null) {
  const match = stored?.match(/^scrypt1\$([a-f0-9]{32})\$([a-f0-9]{128})$/);
  const candidate = (await derive(password, match?.[1] ?? '0'.repeat(32), 64)) as Buffer;
  return timingSafeEqual(candidate, Buffer.from(match?.[2] ?? '0'.repeat(128), 'hex')) && Boolean(match);
}

type User = {
  id: string;
  name: string;
  dept_id: string | null;
  status: string;
  deleted_at: Date | null;
  phone_hmac: string | null;
  token_version: number;
  version: number;
  service_fields: Record<string, unknown>;
};
type Allow = {
  id: string;
  active: boolean;
  deleted_at: Date | null;
  started: boolean;
  expired: boolean;
  preset_name: string | null;
  dept_id: string | null;
  bound_user_id: string | null;
  reserved_user_id: string | null;
  version: number;
  service_fields: Record<string, unknown>;
};
async function userRow(tx: TransactionContext, id: string, lock: 'SHARE' | 'UPDATE' = 'SHARE') {
  const row = (
    await tx.query<User>(
      'SELECT id,name,dept_id,status,deleted_at,phone_hmac,token_version,version,service_fields FROM sys_user WHERE id=$1 FOR ' +
        lock,
      [id],
    )
  ).rows[0];
  if (!row || row.status !== 'active' || row.deleted_at) deny(errorCode.accountDisabled, '账号已停用或移除');
  return row;
}
async function allowRow(tx: TransactionContext, hmac: string, lock: 'SHARE' | 'UPDATE' = 'SHARE') {
  const row = (
    await tx.query<Allow>(
      `SELECT id,active,deleted_at,valid_from IS NULL OR valid_from<=clock_timestamp() AS started,
    expires_at<=clock_timestamp() AS expired,preset_name,dept_id,bound_user_id,reserved_user_id,version,service_fields
    FROM sys_mp_allowlist WHERE phone_hmac=$1 FOR ` + lock,
      [hmac],
    )
  ).rows[0];
  if (!row) deny(errorCode.allowlistNotFound, '手机号未在登录白名单');
  if (!row.active || row.deleted_at) deny(errorCode.accountDisabled, '白名单已停用或撤销');
  if (!row.started || row.expired) deny(errorCode.allowlistExpired, '白名单不在有效期内');
  return row;
}
async function wxIdentity(tx: TransactionContext, userId: string) {
  const result = await tx.query<{ openid: string }>(
    "SELECT openid FROM sys_user_identity WHERE provider='wechat_openid_sha256' AND user_id=$1 AND deleted_at IS NULL FOR SHARE",
    [userId],
  );
  return result.rows[0]?.openid;
}
async function principal(tx: TransactionContext, user: User, client: Client, requiredIdentity?: string) {
  const identity = await wxIdentity(tx, user.id);
  if (requiredIdentity && identity !== requiredIdentity) invalid();
  if (client === 'miniprogram') {
    if (!user.phone_hmac) deny('PHONE_REQUIRED', '请授权微信手机号');
    const allow = await allowRow(tx, user.phone_hmac!);
    if (allow.bound_user_id !== user.id) deny('PHONE_REQUIRED', '请重新绑定微信手机号');
    if (
      client === 'miniprogram' &&
      (!identity ||
        (user.service_fields?.proof as { verified?: boolean; identity?: string } | undefined)?.verified !==
          true ||
        (user.service_fields.proof as { identity?: string }).identity !== identity)
    )
      deny('PHONE_REQUIRED', '请授权微信手机号');
  }
  const access = await loadAccess(tx, user.id, client);
  if (!access.roleIds.length) deny('FORBIDDEN', '账号尚未分配有效角色', 403);
  return {
    userId: user.id,
    identity: identity ?? digest('web-principal:' + user.id),
    deptId: user.dept_id,
    ...access,
  };
}
type Ticket = {
  id: string;
  user_id: string;
  token_version: number;
  identity_digest: string | null;
  version: number;
};
async function sessionTicket(tx: TransactionContext, raw: unknown, client: Client, refresh = false) {
  if (typeof raw !== 'string' || !hex.test(raw)) return invalid();
  const lookup = refresh ? 'refresh_digest' : 'token_digest';
  const expires = refresh ? 'refresh_expires_at' : 'expires_at';
  const found = await tx.query<Ticket>(
    'SELECT id,user_id,token_version,identity_digest,version FROM sys_user_access_token WHERE ' +
      lookup +
      '=$1 AND client_scope=$2 AND revoked_at IS NULL AND deleted_at IS NULL AND ' +
      expires +
      ' > clock_timestamp() FOR ' +
      (refresh ? 'UPDATE' : 'SHARE'),
    [digest(raw), client],
  );
  return found.rows[0] ?? invalid();
}
export async function authenticate(
  tx: TransactionContext,
  raw: string | undefined,
  client: Client,
  verifiedIdentity?: string,
) {
  const ticket = await sessionTicket(tx, raw, client);
  if (client === 'miniprogram' && (!verifiedIdentity || ticket.identity_digest !== verifiedIdentity)) invalid();
  const user = await userRow(tx, ticket.user_id);
  if (user.token_version !== ticket.token_version) invalid();
  return principal(tx, user, client, ticket.identity_digest ?? undefined);
}
async function issue(tx: TransactionContext, user: User, client: Client, wx?: string) {
  const p = await principal(tx, user, client, wx);
  const access_token = token(),
    refresh_token = token();
  const identity = await wxIdentity(tx, user.id);
  const policy = await tx.query<{ access_seconds: number; refresh_seconds: number }>(
    'SELECT access_seconds, refresh_seconds FROM senche.session_policy_v1()',
  );
  await tx.query(
    `INSERT INTO sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,
    refresh_expires_at,client_scope,token_version,identity_digest)
    VALUES ($1,$2,$3,$4,clock_timestamp()+(SELECT access_interval FROM senche.session_policy_v1()),
      clock_timestamp()+(SELECT refresh_interval FROM senche.session_policy_v1()),$5,$6,$7)`,
    [
      randomUUID(),
      user.id,
      digest(access_token),
      digest(refresh_token),
      client,
      user.token_version,
      identity ?? null,
    ],
  );
  return {
    access_token,
    refresh_token,
    expires_in: policy.rows[0].access_seconds,
    refresh_expires_in: policy.rows[0].refresh_seconds,
    user: { id: user.id, name: user.name, dept_id: user.dept_id },
    permissions: p.permissions,
    menus: p.menus,
    roleIds: p.roleIds,
  };
}
export async function revokeUserSessions(tx: TransactionContext, userId: string, clientScope?: Client) {
  const user = await tx.query<{ version: number }>('SELECT version FROM sys_user WHERE id=$1 FOR UPDATE', [
    userId,
  ]);
  if (!user.rowCount) deny('USER_NOT_FOUND', '用户不存在', 404);
  await tx.query(
    'UPDATE sys_user SET token_version=token_version+1,version=version+1,updated_at=now() WHERE id=$1 AND version=$2',
    [userId, user.rows[0].version],
  );
  await tx.query(
    `UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now()
    WHERE user_id=$1 AND revoked_at IS NULL AND ($2::text IS NULL OR client_scope=$2)`,
    [userId, clientScope ?? null],
  );
}
function native(ctx: AuthContext) {
  if (ctx.client === 'miniprogram' && ctx.sessionIdentityDigest && hex.test(ctx.sessionIdentityDigest)) return ctx.sessionIdentityDigest;
  if (ctx.client !== 'miniprogram' || !ctx.openId) return invalid();
  return digest(ctx.openId);
}
async function bindPhone(tx: TransactionContext, ctx: AuthContext, code: string) {
  const identity = native(ctx);
  if (!ctx.getPhoneNumber || !ctx.phoneSecret || ctx.phoneSecret.length < 32)
    deny('AUTH_SETUP', '手机号验证未配置', 503);
  let phoneFields;
  try {
    const phone = await ctx.getPhoneNumber!(code);
    if (String(phone.countryCode) !== '86') throw new Error();
    phoneFields = phoneNumberFields(phone.purePhoneNumber, ctx.phoneSecret);
  } catch {
    return deny('PHONE_AUTH', '手机号验证失败，请重新授权', 400);
  }
  const { phoneHmac, phoneMasked } = phoneFields;
  // Serialize two first-time attempts for either the same WeChat identity or the same phone.
  for (const key of ['wx/' + identity, 'phone/' + phoneHmac].sort())
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [key]);
  const allow = await allowRow(tx, phoneHmac, 'UPDATE');
  const identities = await tx.query<{ user_id: string; unionid_digest: string | null }>(
    `SELECT user_id,unionid_digest FROM sys_user_identity
    WHERE provider='wechat_openid_sha256' AND openid=$1 AND deleted_at IS NULL FOR UPDATE`,
    [identity],
  );
  const byPhone = (
    await tx.query<{ id: string }>('SELECT id FROM sys_user WHERE phone_hmac=$1 FOR UPDATE', [phoneHmac])
  ).rows[0];
  const ids = new Set(
    [allow.bound_user_id, allow.reserved_user_id, identities.rows[0]?.user_id, byPhone?.id].filter(
      (v): v is string => Boolean(v),
    ),
  );
  if (ids.size > 1) deny('IDENTITY_CONFLICT', '手机号或微信已绑定其他成员', 409);
  const existing = [...ids][0];
  const firstBinding = !allow.bound_user_id && !allow.reserved_user_id;
  const userId = existing ?? 'user-' + randomUUID();
  const union = ctx.unionId ? digest(ctx.unionId) : null;
  if (identities.rows[0]?.unionid_digest && union && identities.rows[0].unionid_digest !== union)
    return invalid();
  const grants = (
    await tx.query<{ id: string }>(
      `SELECT role.id FROM sys_mp_allowlist_role link JOIN sys_role role ON role.id=link.role_id
    WHERE link.allowlist_id=$1 AND link.deleted_at IS NULL AND role.deleted_at IS NULL FOR SHARE OF role,link`,
      [allow.id],
    )
  ).rows.map((r) => r.id);
  const review = { identity, verified: true };
  if (existing) {
    const u = await userRow(tx, existing, 'UPDATE');
    const wx = await wxIdentity(tx, userId);
    if ((u.phone_hmac && u.phone_hmac !== phoneHmac) || (wx && wx !== identity))
      deny('IDENTITY_CONFLICT', '手机号或微信已绑定其他成员', 409);
    await tx.query(
      `UPDATE sys_user SET phone_hmac=$2,phone_masked=$3,
      dept_id=CASE WHEN $5 THEN COALESCE($6,dept_id) ELSE dept_id END,
      service_fields=jsonb_set(service_fields,'{proof}',$4),version=version+1,updated_at=now() WHERE id=$1 AND version=$7`,
      [userId, phoneHmac, phoneMasked, JSON.stringify(review), firstBinding, allow.dept_id, u.version],
    );
  } else {
    if (!grants.length) deny('FORBIDDEN', '白名单尚未分配有效角色', 403);
    const role =
      grants.includes('super_admin') || grants.includes('warehouse_manager')
        ? 'admin'
        : grants.includes('internal_buyer')
          ? 'internalBuyer'
          : 'buyer';
    await tx.query(
      `INSERT INTO sys_user(id,name,dept_id,status,phone_hmac,phone_masked,service_fields) VALUES($1,$2,$3,'active',$4,$5,$6)`,
      [
        userId,
        allow.preset_name || String(allow.service_fields?.name || '仓库成员'),
        allow.dept_id,
        phoneHmac,
        phoneMasked,
        JSON.stringify({ attributes: { role }, proof: review }),
      ],
    );
  }
  if (firstBinding)
    for (const role of grants)
      await tx.query(
        `INSERT INTO sys_user_role(id,user_id,role_id) VALUES($1,$2,$3)
    ON CONFLICT(user_id,role_id) DO UPDATE SET deleted_at=NULL,version=sys_user_role.version+1 WHERE sys_user_role.deleted_at IS NOT NULL`,
        [randomUUID(), userId, role],
      );
  await tx.query(
    `INSERT INTO sys_user_identity(id,user_id,provider,openid,unionid_digest) VALUES ($1,$2,'wechat_openid_sha256',$3,$4)
    ON CONFLICT(provider,openid) DO UPDATE SET user_id=EXCLUDED.user_id,unionid_digest=COALESCE(EXCLUDED.unionid_digest,sys_user_identity.unionid_digest),
    deleted_at=NULL,version=sys_user_identity.version+1,updated_at=now()`,
    ['wx-sha256/' + identity, userId, identity, union],
  );
  await tx.query(
    'UPDATE sys_mp_allowlist SET bound_user_id=$1,reserved_user_id=NULL,version=version+1,updated_at=now() WHERE id=$2 AND version=$3',
    [userId, allow.id, allow.version],
  );
  if (!allow.bound_user_id || !identities.rowCount)
    await tx.query(
      `INSERT INTO sys_audit_log(id,actor_id,action,object_id,detail)
    VALUES ($1,$2,'auth.mpBindPhone',$3,'{}')`,
      [randomUUID(), userId, allow.id],
    );
  return issue(tx, await userRow(tx, userId), 'miniprogram', identity);
}

async function consumeBudget(tx: TransactionContext, key: string, maximum: number, seconds: number, cache?: AuthCache) {
  if (cache) {
    if (await cache.attempts(digest(key),seconds) > maximum) deny('RATE_LIMIT', '尝试次数过多，请稍后重试', 429);
    return;
  }
  const { rows } = await tx.query<{ attempts: number }>(
    `INSERT INTO sys_login_rate(bucket,attempts,resets_at)
    VALUES($1,1,clock_timestamp()+make_interval(secs=>$2))
    ON CONFLICT(bucket) DO UPDATE SET
      attempts=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN 1 ELSE sys_login_rate.attempts+1 END,
      resets_at=CASE WHEN sys_login_rate.resets_at<=clock_timestamp() THEN EXCLUDED.resets_at ELSE sys_login_rate.resets_at END
    RETURNING attempts`,
    [digest(key), seconds],
  );
  if (rows[0].attempts > maximum) deny('RATE_LIMIT', '尝试次数过多，请稍后重试', 429);
}
export function challengeDigest(id: string, answer: string, secret: string) {
  return createHmac('sha256', secret)
    .update('captcha/' + id + '/' + answer)
    .digest('hex');
}
function rateSource(ctx: AuthContext) {
  return digest('login-source/' + (ctx.rateKey || 'unavailable'));
}
function webOnly(ctx: AuthContext) {
  if (ctx.client !== 'web') deny('FORBIDDEN', '此操作仅限 Web 登录', 403);
}
async function makeChallenge(tx: TransactionContext, ctx: AuthContext) {
  webOnly(ctx);
  if (!ctx.phoneSecret || ctx.phoneSecret.length < 32) deny('AUTH_SETUP', '登录验证未配置', 503);
  const source = rateSource(ctx);
  await consumeBudget(tx, 'captcha/' + source, 60, 300, ctx.authCache);
  const id = randomUUID(),
    answer = String(randomInt(1000000)).padStart(6, '0');
  await tx.query('DELETE FROM sys_login_challenge WHERE expires_at<=now()');
  await tx.query('DELETE FROM sys_web_login_code WHERE expires_at<=now()');
  await tx.query("DELETE FROM sys_login_rate WHERE resets_at<=now()-interval '1 hour'");
  const answerDigest = challengeDigest(id, answer, ctx.phoneSecret!);
  if (ctx.authCache) await ctx.authCache.putChallenge(id,source,answerDigest);
  else await tx.query(
    `INSERT INTO sys_login_challenge(id,answer_digest,source_digest,expires_at)
    VALUES($1,$2,$3,clock_timestamp()+interval '2 minutes')`,
    [id, answerDigest, source],
  );
  return { challengeId: id, image: challengeImage(answer) };
}
const credentials = z
  .object({
    account: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(128),
    challengeId: z.string().uuid(),
    answer: z.string().regex(/^\d{6}$/),
  })
  .strict();

async function passwordLogin(tx: TransactionContext, ctx: AuthContext, values: z.infer<typeof credentials>) {
  webOnly(ctx);
  if (!ctx.phoneSecret || ctx.phoneSecret.length < 32) deny('AUTH_SETUP', '登录验证未配置', 503);
  const source = rateSource(ctx);
  await consumeBudget(tx, 'password-source/' + source, 80, 900, ctx.authCache);
  const answerDigest = ctx.authCache ? await ctx.authCache.takeChallenge(values.challengeId,source) : (
    await tx.query<{ answer_digest: string }>(
      `DELETE FROM sys_login_challenge WHERE id=$1 AND source_digest=$2
    AND expires_at>clock_timestamp() RETURNING answer_digest`,
      [values.challengeId, source],
    )
  ).rows[0]?.answer_digest;
  if (
    !answerDigest ||
    !timingSafeEqual(
      Buffer.from(answerDigest, 'hex'),
      Buffer.from(challengeDigest(values.challengeId, values.answer, ctx.phoneSecret!), 'hex'),
    )
  )
    deny('INVALID_CAPTCHA', '验证码无效或已用，请换一张', 400);
  let phoneHmac: null | string = null;
  try {
    phoneHmac = phoneNumberFields(values.account, ctx.phoneSecret).phoneHmac;
  } catch {
    /* Username login. */
  }
  await consumeBudget(tx, 'password-account/' + (phoneHmac ?? values.account), 10, 900, ctx.authCache);
  const found = await tx.query<{ id: string; password_hash: string | null }>(
    'SELECT id,password_hash FROM sys_user WHERE deleted_at IS NULL AND ' +
      (phoneHmac ? 'phone_hmac=$1' : 'username=$1') +
      ' FOR SHARE',
    [phoneHmac ?? values.account],
  );
  const user = found.rows[0];
  if (!(await verifyPassword(values.password, user?.password_hash)) || !user)
    deny('INVALID_CREDENTIALS', '账号或密码无效');
  return issue(tx, await userRow(tx, user.id), 'web');
}

const authActions = new Set([
  'auth.captcha',
  'auth.webProfile',
  'auth.passwordLogin',
  'auth.mpBindPhone',
  'auth.mpSession',
  'auth.refresh',
  'issueWebLogin',
  'webLogin',
  'webLogout',
]);
export type AuthResult =
  { ok: true; data: Record<string, unknown> } | { ok: false; status: number; code: string; message: string };
async function handle(
  tx: TransactionContext,
  action: string,
  args: unknown[],
  ctx: AuthContext,
): Promise<Record<string, unknown>> {
  switch (action) {
    case 'auth.webProfile': {
      webOnly(ctx);
      const session=await authenticate(tx,ctx.accessToken,'web');
      const user=await userRow(tx,session.userId);
      const scope=await tx.query<{workspace_id:string}>('SELECT workspace_id FROM gateway_workspace WHERE singleton');
      return {user:{id:user.id,name:user.name,active:true,role:session.roleIds[0]},permissions:session.permissions,
        workspace:{id:scope.rows[0].workspace_id,memberId:user.id,accountId:user.id}};
    }
    case 'auth.captcha':
      return makeChallenge(tx, ctx);
    case 'auth.passwordLogin':
      return passwordLogin(tx, ctx, credentials.parse(args[0]));
    case 'auth.mpBindPhone':
      return bindPhone(tx, ctx, z.object({ code: z.string().min(1).max(1024) }).parse(args[0]).code);
    case 'auth.mpSession': {
      const identity = native(ctx);
      const result = await tx.query<{ user_id: string; unionid_digest: string | null }>(
        `SELECT user_id,unionid_digest FROM sys_user_identity
        WHERE provider='wechat_openid_sha256' AND openid=$1 AND deleted_at IS NULL FOR SHARE`,
        [identity],
      );
      if (!result.rowCount) deny('PHONE_REQUIRED', '请授权微信手机号');
      const row = result.rows[0];
      if (row.unionid_digest && ctx.unionId && row.unionid_digest !== digest(ctx.unionId)) invalid();
      return issue(tx, await userRow(tx, row.user_id), 'miniprogram', identity);
    }
    case 'auth.refresh': {
      const wx = ctx.client === 'miniprogram' ? native(ctx) : undefined;
      const raw =
        ctx.client === 'web'
          ? ctx.refreshToken
          : z.object({ refresh_token: z.string() }).parse(args[0]).refresh_token;
      const ticket = await sessionTicket(tx, raw, ctx.client, true);
      if (wx && ticket.identity_digest !== wx) invalid();
      const user = await userRow(tx, ticket.user_id);
      if (user.token_version !== ticket.token_version) invalid();
      const replacement = await issue(tx, user, ctx.client, ticket.identity_digest ?? undefined);
      const changed = await tx.query(
        'UPDATE sys_user_access_token SET revoked_at=now(),version=version+1,updated_at=now() WHERE id=$1 AND version=$2 AND revoked_at IS NULL',
        [ticket.id, ticket.version],
      );
      if (changed.rowCount !== 1) invalid();
      return replacement;
    }
    case 'issueWebLogin': {
      const identity = native(ctx);
      const nativeUser = await authenticate(tx, ctx.accessToken, 'miniprogram', identity);
      const user = await userRow(tx, nativeUser.userId);
      const p = await principal(tx, user, 'web', identity);
      if (!p.permissions.length) deny('FORBIDDEN', '没有 Web 访问权限', 403);
      const code = token();
      await tx.query(
        "INSERT INTO sys_web_login_code(digest,user_id,identity_digest,token_version,expires_at) VALUES($1,$2,$3,$4,clock_timestamp()+interval '60 seconds')",
        [digest(code), user.id, identity, user.token_version],
      );
      return { token: code, expires_in: 60 };
    }
    case 'webLogin': {
      webOnly(ctx);
      const raw = ctx.accessToken ?? args[0];
      if (typeof raw !== 'string' || !hex.test(raw)) return invalid();
      const row = (
        await tx.query<{ user_id: string; identity_digest: string; token_version: number }>(
          `DELETE FROM sys_web_login_code WHERE digest=$1 AND expires_at>clock_timestamp()
        RETURNING user_id,identity_digest,token_version`,
          [digest(raw)],
        )
      ).rows[0];
      if (!row) return invalid();
      const user = await userRow(tx, row.user_id);
      if (user.token_version !== row.token_version) invalid();
      return issue(tx, user, 'web', row.identity_digest);
    }
    case 'webLogout': {
      webOnly(ctx);
      const presented = ctx.accessToken ?? ctx.refreshToken;
      if (presented && hex.test(presented)) {
        const ticket = await tx.query<{ user_id: string }>(
          `SELECT t.user_id FROM sys_user_access_token t
          JOIN sys_user u ON u.id=t.user_id AND u.token_version=t.token_version
          WHERE t.client_scope='web' AND (t.token_digest=$1 OR t.refresh_digest=$1)
          FOR UPDATE OF t,u`,
          [digest(presented)],
        );
        if (ticket.rowCount) await revokeUserSessions(tx, ticket.rows[0].user_id, 'web');
      }
      return {};
    }
    default:
      throw new Error('Unsupported auth operation');
  }
}
export async function dispatchAuth(
  tx: TransactionContext,
  action: string,
  args: unknown[],
  ctx: AuthContext,
): Promise<AuthResult | null> {
  if (!authActions.has(action)) return null;
  // Failed passwords and challenges commit their rate counts and consumed challenges.
  // All binding, session and identity changes roll back together on a business error.
  const loginAttempt = action === 'auth.passwordLogin' || action === 'auth.captcha';
  await tx.query('SAVEPOINT auth_operation');
  try {
    const result = await handle(tx, action, args, ctx);
    await tx.query('RELEASE SAVEPOINT auth_operation');
    return { ok: true, data: result };
  } catch (error) {
    const expected = error instanceof AuthError || error instanceof z.ZodError;
    if (!loginAttempt || !expected) await tx.query('ROLLBACK TO SAVEPOINT auth_operation');
    await tx.query('RELEASE SAVEPOINT auth_operation');
    if (error instanceof AuthError)
      return { ok: false, status: error.status, code: error.code, message: error.message };
    if (error instanceof z.ZodError)
      return { ok: false, status: 400, code: 'INVALID_INPUT', message: '请求字段无效' };
    if (typeof error === 'object' && error && 'code' in error && error.code === '23505')
      return { ok: false, status: 409, code: 'IDENTITY_CONFLICT', message: '身份绑定冲突' };
    throw error;
  }
}
