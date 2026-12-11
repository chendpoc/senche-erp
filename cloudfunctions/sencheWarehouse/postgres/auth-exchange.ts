import { signBridgeAssertion } from './bridge.ts';
import type { AuthContext } from './auth.ts';
import { failure } from './shared-rpc.ts';

// The action channel exists so the mini program can reach the unified server without a filed custom domain.
// wx.cloud.callFunction is not subject to the request-domain allowlist, so the function performs the token
// exchange on the client's behalf. See docs/miniprogram-cloud-bridge.md.
export const EXCHANGE_ACTIONS = ['auth.exchange', 'auth.exchangeRefresh'] as const;
export type ExchangeAction = (typeof EXCHANGE_ACTIONS)[number];

export const isExchange = (action: string): action is ExchangeAction =>
  (EXCHANGE_ACTIONS as readonly string[]).includes(action);

const ACCESS_TOKEN = /^[A-Za-z0-9._~+/-]{16,4096}$/;

export async function exchangeSession(
  action: string,
  args: unknown,
  ctx: AuthContext,
  appid: string,
  origin: string | undefined,
  signingKey: string | undefined,
  request: typeof fetch = fetch,
) {
  if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin || !origin.startsWith('https://') ||
      !signingKey || Buffer.byteLength(signingKey) < 32) return failure('AUTH_SETUP');
  if (ctx.client !== 'miniprogram' || !ctx.openId) return failure('UNAUTHORIZED');
  if (!Array.isArray(args)) return failure('INVALID_INPUT');

  let path: string;
  let body: unknown;
  if (action === 'auth.exchangeRefresh') {
    // A refresh must not mint a fresh assertion: the caller proves possession of the refresh token instead.
    const token = args[0];
    if (typeof token !== 'string' || !ACCESS_TOKEN.test(token)) return failure('INVALID_INPUT');
    path = '/api/auth/refresh';
    body = { refresh_token: token };
  } else {
    // Same assertion the bridge already signs; the optional phone binding code is unwrapped here once, so
    // the unified server receives a single credential rather than a raw WeChat code.
    let phone_e164: string | undefined;
    const bind = args[0] && typeof args[0] === 'object' ? (args[0] as Record<string, unknown>) : undefined;
    if (bind && typeof bind.code === 'string' && bind.code) {
      if (!ctx.getPhoneNumber) return failure('AUTH_SETUP');
      try {
        const phone = await ctx.getPhoneNumber(bind.code);
        if (String(phone.countryCode) !== '86' || !/^1[3-9]\d{9}$/.test(phone.purePhoneNumber)) return failure('PHONE_AUTH');
        phone_e164 = '+86' + phone.purePhoneNumber;
      } catch (error) {
        const e = error as { code?: unknown; errCode?: unknown; name?: unknown; errMsg?: unknown; message?: unknown };
        const code = (e && (e.code ?? e.errCode ?? e.name)) || 'unknown';
        const detail = String(e?.errMsg ?? e?.message ?? '')
          .replace(/1[3-9]\d{9}/g, '<phone>').replace(/[A-Za-z0-9_-]{24,}/g, '<redacted>').slice(0, 300);
        console.error('auth.exchange.phone', code, detail);
        return failure('PHONE_AUTH');
      }
    }
    const assertion = signBridgeAssertion({ openid: ctx.openId, appid, unionid: ctx.unionId,
      operation: phone_e164 ? 'bind' : 'session', phone_e164 }, signingKey);
    path = '/api/auth/wechat';
    body = { assertion };
  }

  try {
    const response = await request(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
    const reply = await response.json();
    if (typeof reply?.ok !== 'boolean' || reply.ok !== response.ok) return failure('UNAVAILABLE');
    // Credentials never leave the function unparsed: the shape is validated so a malformed upstream reply
    // cannot put the client into a half-authenticated state.
    if (reply.ok && (!reply.data || typeof reply.data.access_token !== 'string' ||
        !Array.isArray(reply.data.permissions))) return failure('UNAVAILABLE');
    return reply.ok ? reply : { ...reply, status: response.status };
  } catch { return failure('UNAVAILABLE'); }
}
