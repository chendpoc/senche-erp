import { signBridgeAssertion } from './bridge.mts';
import type { AuthContext } from './auth.mts';
import { failure } from './shared-rpc.mts';

export const isBridgeLogin = (action: string) =>
  ['auth.mpSession','joinStatus','auth.mpBindPhone','loginPhone'].includes(action);

export async function forwardBridgeLogin(action: string, args: unknown, ctx: AuthContext, appid: string,
  origin: string | undefined, signingKey: string | undefined, request: typeof fetch = fetch) {
  if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://') ||
      !signingKey || Buffer.byteLength(signingKey) < 32) return failure('AUTH_SETUP');
  if (ctx.client !== 'miniprogram' || !ctx.openId) return failure('UNAUTHORIZED');
  if (!isBridgeLogin(action) || !Array.isArray(args)) return failure('INVALID_INPUT');
  const bind = action === 'auth.mpBindPhone' || action === 'loginPhone';
  let phone_e164: string | undefined;
  if (bind) {
    const code = action === 'loginPhone' ? args[0] : args[0]?.code;
    if (typeof code !== 'string' || !code || code.length > 1024) return failure('INVALID_INPUT');
    if (!ctx.getPhoneNumber) return failure('AUTH_SETUP');
    try {
      const phone = await ctx.getPhoneNumber(code);
      if (String(phone.countryCode) !== '86' || !/^1[3-9]\d{9}$/.test(phone.purePhoneNumber)) return failure('PHONE_AUTH');
      phone_e164 = '+86' + phone.purePhoneNumber;
    } catch { return failure('PHONE_AUTH'); }
  }
  try {
    const assertion = signBridgeAssertion({ openid:ctx.openId, appid, unionid:ctx.unionId,
      operation:bind ? 'bind' : 'session', phone_e164 }, signingKey);
    const response = await request(origin + '/api/auth/wechat', { method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({assertion}), redirect:'error', signal:AbortSignal.timeout(12000) });
    const reply = await response.json();
    if (typeof reply?.ok !== 'boolean' || reply.ok !== response.ok) return failure('UNAVAILABLE');
    return reply.ok ? reply : { ...reply, status: response.status };
  } catch { return failure('UNAVAILABLE'); }
}
