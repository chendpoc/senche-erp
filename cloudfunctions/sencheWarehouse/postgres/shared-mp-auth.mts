import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { phoneNumberFields, type AuthContext } from './auth.mts';
import { accessFromRows } from './rbac-access.mts';

import { sharedRpc, failure, targetEnvironment } from './shared-rpc.mts';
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
    const reply = await sharedRpc('senche_mp_auth_v1',{
        workspace, operation, identity_hash: digest(ctx.openId), union_hash: ctx.unionId ? digest(ctx.unionId) : null,
        phone_hash: fields?.phoneHmac ?? null, masked_phone: fields?.phoneMasked ?? null,
        previous_refresh_hash: refresh ?? null, access_hash: digest(accessToken), refresh_hash: digest(refreshToken),
      },apiKey,request);
    if (!reply.ok) return reply;
    const body = reply.body;
    const parsed = rpcResult.safeParse(body);
    if (!parsed.success) return failure('UNAVAILABLE');
    const { menus, permissions } = accessFromRows(parsed.data.access);
    return {ok: true, data: {access_token: accessToken, refresh_token: refreshToken, expires_in: 900,
      user: parsed.data.user, menus, permissions}};
  } catch { return failure('UNAVAILABLE'); }
}
