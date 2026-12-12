import { errorCode } from '@senche/constants';
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AuthError,
  challengeDigest,
  phoneNumberFields,
  verifyPassword,
} from '@senche/warehouse/postgres/auth';
import { challengeImage } from '@senche/warehouse/postgres/auth-captcha';
import { exchangeBridgeAssertion } from '@senche/warehouse/postgres/bridge';
import { accessFromRows } from '@senche/warehouse/postgres/rbac-access';
import { sharedRpc } from '@senche/warehouse/postgres/shared-rpc';
import { sharedWebSession } from '@senche/warehouse/postgres/shared-web-session';
import type { Runtime } from './runtime.js';

const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(32).toString('hex');
const secret = z.string().regex(/^[a-f0-9]{64}$/);
const client = z.enum(['web', 'miniprogram']);
const credential = z.object({ client, token: secret }).strict();
const account = z
  .object({
    account: z.string().trim().min(1).max(128),
    password: z.string().min(1).max(128),
    challengeId: z.uuid(),
    answer: z.string().regex(/^\d{6}$/),
  })
  .strict();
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
function profile(body: unknown, clientScope: 'web' | 'miniprogram') {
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
type Op =
  'profile' | 'captcha' | 'password' | 'issue' | 'exchange' | 'refresh' | 'logout' | 'wechat';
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
      'senche_stage_auth_v1',
      { workspace: rt.workspace, operation, input: fields },
      shared!.apiKey,
      shared!.request,
    );
    if (!result.ok) throw new AuthError(result.code, result.message, result.status);
    const denied = z
      .object({ denied: z.enum(['RATE_LIMIT', 'INVALID_CAPTCHA']) })
      .safeParse(result.body);
    if (denied.success)
      throw denied.data.denied === 'RATE_LIMIT'
        ? new AuthError('RATE_LIMIT', '尝试次数过多', 429)
        : new AuthError('INVALID_CAPTCHA', '验证码无效或已用', 400);
    return result.body;
  }
  const source = hash('login-source/' + (rateKey || 'unavailable'));
  if (op === 'wechat' || op === 'exchange') {
    const result =
      op === 'wechat'
        ? await exchangeBridgeAssertion(
            valid(z.object({ assertion: z.string().max(2048) }).strict(), input).assertion,
            { ...rtConfig(), apiKey: shared.apiKey },
            shared.request,
          )
        : await sharedWebSession(
            'webLogin',
            { client: 'web', accessToken: valid(z.object({ code: secret }).strict(), input).code },
            rt.workspace,
            shared.apiKey,
            shared.request,
          );
    if ('code' in result) throw new AuthError(result.code, result.message, result.status);
    return result.data;
  }
  function rtConfig() {
    return {
      workspace: rt.workspace,
      phoneSecret: rt.phoneSecret,
      signingKey: rt.signingKey,
      appid: rt.appid,
    };
  }
  async function cacheBudget(bucket: string, maximum: number, seconds: number) {
    if (rt.authCache && (await rt.authCache.attempts(hash(bucket), seconds)) > maximum)
      throw new AuthError('RATE_LIMIT', '尝试次数过多', 429);
  }
  if (op === 'captcha') {
    await cacheBudget('captcha/' + source, 60, 300);
    const id = randomUUID(),
      answer = String(randomInt(1000000)).padStart(6, '0');
    const digest = challengeDigest(id, answer, rt.phoneSecret);
    await call('captcha', { id, source, answer: digest });
    await rt.authCache?.putChallenge(id, source, digest);
    return { challengeId: id, image: challengeImage(answer) };
  }
  if (op === 'password') {
    const login = valid(account, input);
    await cacheBudget('password-source/' + source, 80, 900);
    const answer = challengeDigest(login.challengeId, login.answer, rt.phoneSecret);
    const cached = await rt.authCache?.takeChallenge(login.challengeId, source);
    let phone: string | null = null;
    try {
      phone = phoneNumberFields(login.account, rt.phoneSecret).phoneHmac;
    } catch {
      /* account is a username */
    }
    const prepared = z
      .object({
        uid: z.string().nullable(),
        hash: z.string().nullable(),
        version: z.number().nullable(),
      })
      .parse(
        await call('prepare', {
          id: login.challengeId,
          source,
          answer,
          phone,
          name: phone ? null : login.account,
          accountBucket: hash(phone ?? login.account),
        }),
      );
    if (rt.authCache && cached !== answer)
      throw new AuthError('INVALID_CAPTCHA', '验证码无效或已用', 400);
    await cacheBudget('password-account/' + (phone ?? login.account), 10, 900);
    if (!(await verifyPassword(login.password, prepared.hash)) || !prepared.uid)
      throw new AuthError('INVALID_CREDENTIALS', '账号或密码无效');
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
  await call('logout', { client: c.client, access: hash(c.token) });
  return {};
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
