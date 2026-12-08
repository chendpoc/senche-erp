import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { phoneNumberFields, type AuthContext } from './auth.mts';
import { accessFromRows } from './rbac-access.mts';

const targetEnvironment = 'combined-pony-d8g6eu28363d20b29';
const digest = (input: string) => createHash('sha256').update(input).digest('hex');
const token = () => randomBytes(32).toString('hex');
const operations = new Map([
  ['auth.mpSession', 'session'], ['joinStatus', 'session'],
  ['auth.mpBindPhone', 'bind'], ['loginPhone', 'bind'], ['auth.refresh', 'refresh'],
]);
export const supportsSharedMpAuth = (env: string, action: string) => env === targetEnvironment && operations.has(action);

const rpcResult = z.object({
  user: z.object({ id: z.string(), name: z.string(), dept_id: z.string().nullable() }),
  access: z.array(z.object({
    id: z.string(), role_id: z.string(), name: z.string(), type: z.string(),
    parent_id: z.string().nullable(), client_scope: z.string(),
  })).min(1),
});
const reasons = {
  UNAUTHORIZED: [401, '登录已失效，请重新登录'],
  ACCOUNT_DISABLED: [401, '账号已停用或移除'],
  ALLOWLIST_NOT_FOUND: [401, '手机号未在登录白名单'],
  ALLOWLIST_EXPIRED: [401, '白名单不在有效期内'],
  PHONE_REQUIRED: [401, '请授权微信手机号'],
  FORBIDDEN: [403, '账号尚未分配有效角色'],
  IDENTITY_CONFLICT: [409, '手机号或微信已绑定其他成员'],
  INVALID_INPUT: [400, '请求字段无效'],
  TARGET: [403, '演示云函数版本或目标不一致'],
  PHONE_AUTH: [400, '手机号验证失败，请重新授权'],
  AUTH_SETUP: [503, '登录验证未配置'],
  UNAVAILABLE: [503, '暂时无法连接仓库，请重试'],
} as const;
function failure(code: keyof typeof reasons) {
  const [status, message] = reasons[code];
  return {ok: false, status, code, message};
}

export async function sharedMpAuth(
  action: string, args: unknown, ctx: AuthContext, workspace: string,
  apiKey: string | undefined, request: typeof fetch = fetch,
) {
  if (ctx.client !== 'miniprogram' || !ctx.openId || !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId))
    return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  const operation = operations.get(action);
  if (!operation || !Array.isArray(args)) return failure('INVALID_INPUT');
  let fields: ReturnType<typeof phoneNumberFields> | undefined;
  let refresh: string | undefined;
  if (operation === 'bind') {
    const code = action === 'loginPhone' ? args[0] : args[0]?.code;
    if (typeof code !== 'string' || !code || code.length > 1024) return failure('INVALID_INPUT');
    if (!ctx.getPhoneNumber || !ctx.phoneSecret || ctx.phoneSecret.length < 32) return failure('AUTH_SETUP');
    try {
      const phone = await ctx.getPhoneNumber(code);
      if (String(phone.countryCode) !== '86') return failure('PHONE_AUTH');
      fields = phoneNumberFields(phone.purePhoneNumber,ctx.phoneSecret);
    } catch { return failure('PHONE_AUTH'); }
  } else if (operation === 'refresh') {
    if (typeof args[0]?.refresh_token !== 'string') return failure('INVALID_INPUT');
    if (!/^[a-f0-9]{64}$/.test(args[0].refresh_token)) return failure('UNAUTHORIZED');
    refresh = digest(args[0].refresh_token);
  }

  const accessToken = token();
  const refreshToken = token();
  try {
    const response = await request('https://' + targetEnvironment + '.api.tcloudbasegateway.com/v1/rdb/rest/rpc/senche_mp_auth_v1', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace, operation, identity_hash: digest(ctx.openId), union_hash: ctx.unionId ? digest(ctx.unionId) : null,
        phone_hash: fields?.phoneHmac ?? null, masked_phone: fields?.phoneMasked ?? null,
        previous_refresh_hash: refresh ?? null, access_hash: digest(accessToken), refresh_hash: digest(refreshToken),
      }),
    });
    const body: unknown = await response.json();
    if (!response.ok) {
      const error = z.object({ code: z.string(), message: z.string() }).safeParse(body);
      if (error.success) {
        if (error.data.code === '23505') return failure('IDENTITY_CONFLICT');
        if (error.data.code === 'P0001' && Object.hasOwn(reasons,error.data.message))
          return failure(error.data.message as keyof typeof reasons);
      }
      return failure('UNAVAILABLE');
    }
    const parsed = rpcResult.safeParse(body);
    if (!parsed.success) return failure('UNAVAILABLE');
    const { menus, permissions } = accessFromRows(parsed.data.access);
    return {ok: true, data: {access_token: accessToken, refresh_token: refreshToken, expires_in: 900,
      user: parsed.data.user, menus, permissions}};
  } catch { return failure('UNAVAILABLE'); }
}
