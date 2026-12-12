import { errorCode, warehouseAction } from '@senche/constants';
import { signBridgeAssertion } from './bridge.ts';
import type { AuthContext } from './auth.ts';
import { failure } from './shared-rpc.ts';
import { wechatPhoneFailureCode } from './wechat-phone.ts';

// The action channel exists so the mini program can reach the unified server without a filed custom domain.
// wx.cloud.callFunction is not subject to the request-domain allowlist, so the function performs the token
// exchange on the client's behalf. See docs/miniprogram-cloud-bridge.md.
export const EXCHANGE_ACTIONS = [warehouseAction.authExchange, warehouseAction.authExchangeRefresh] as const;
export type ExchangeAction = (typeof EXCHANGE_ACTIONS)[number];

export const isExchange = (action: string): action is ExchangeAction =>
  (EXCHANGE_ACTIONS as readonly string[]).includes(action);

const ACCESS_TOKEN = /^[A-Za-z0-9._~+/-]{16,4096}$/;
const object = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const clean = (value: unknown) => String(value ?? '')
  .replace(/1[3-9]\d{9}/g, '<phone>')
  .replace(/[A-Za-z0-9_-]{24,}/g, '<redacted>')
  .slice(0, 500);

export function exchangeErrorDetails(error: unknown) {
  const e = object(error);
  const response = object(e.response);
  const cause = object(e.cause);
  return {
    code: clean(e.code ?? e.errCode ?? e.name ?? 'unknown'),
    message: clean(e.errMsg ?? e.message ?? ''),
    ...(response.status || response.statusCode ? { status: clean(response.status ?? response.statusCode) } : {}),
    ...(cause.code || cause.errCode || cause.message ? {
      causeCode: clean(cause.code ?? cause.errCode ?? cause.name ?? ''),
      causeMessage: clean(cause.message ?? cause.errMsg ?? ''),
    } : {}),
    keys: Object.keys(e).sort().slice(0, 16),
  };
}

// 手机号只走微信官方 HTTPS 路线，credentialMode 不再描述 SDK 凭据（它不能证明实际生效的凭据），
// 只说明这条路线是否已配置。
function credentialMode() {
  return process.env.SENCHE_WX_APP_SECRET ? 'wechat-https' : 'unconfigured';
}
function log(stage: string, details: Record<string, unknown> = {}) {
  console.log('auth.exchange.' + stage, JSON.stringify(details));
}
function logError(stage: string, error: unknown, details: Record<string, unknown> = {}) {
  console.error('auth.exchange.' + stage, JSON.stringify({ ...exchangeErrorDetails(error), ...details }));
}
function validOrigin(origin: string | undefined) {
  return Boolean(origin && URL.canParse(origin) && new URL(origin).origin === origin && origin.startsWith('https://'));
}

export async function exchangeSession(
  action: string,
  args: unknown,
  ctx: AuthContext,
  appid: string,
  origin: string | undefined,
  signingKey: string | undefined,
  request: typeof fetch = fetch,
) {
  const started = Date.now();
  const mode = credentialMode();
  log('start', {
    action: clean(action), region: 'ap-shanghai', credentialMode: mode,
    argsArray: Array.isArray(args), client: clean(ctx.client), hasOpenId: Boolean(ctx.openId),
    originConfigured: Boolean(origin), originValid: validOrigin(origin),
    signingKeyConfigured: Boolean(signingKey), signingKeyValid: Boolean(signingKey && Buffer.byteLength(signingKey) >= 32),
  });
  if (!validOrigin(origin) || !signingKey || Buffer.byteLength(signingKey) < 32) {
    log('setup.invalid', { originValid: validOrigin(origin), signingKeyValid: Boolean(signingKey && Buffer.byteLength(signingKey) >= 32) });
    return failure(errorCode.authSetup);
  }
  if (ctx.client !== 'miniprogram' || !ctx.openId) {
    log('identity.invalid', { client: clean(ctx.client), hasOpenId: Boolean(ctx.openId) });
    return failure(errorCode.unauthorized);
  }
  if (!Array.isArray(args)) {
    log('arguments.invalid', { argsArray: false });
    return failure(errorCode.invalidInput);
  }

  let path: string;
  let body: unknown;
  if (action === warehouseAction.authExchangeRefresh) {
    // A refresh must not mint a fresh assertion: the caller proves possession of the refresh token instead.
    const token = args[0];
    if (typeof token !== 'string' || !ACCESS_TOKEN.test(token)) {
      log('refresh.invalid', { tokenType: typeof token, tokenLength: typeof token === 'string' ? token.length : 0 });
      return failure(errorCode.invalidInput);
    }
    path = '/api/auth/refresh';
    body = { refresh_token: token };
  } else {
    // Same assertion the bridge already signs; the optional phone binding code is unwrapped here once, so
    // the unified server receives a single credential rather than a raw WeChat code.
    let phone_e164: string | undefined;
    const bind = args[0] && typeof args[0] === 'object' ? (args[0] as Record<string, unknown>) : undefined;
    if (bind && typeof bind.code === 'string' && bind.code) {
      if (!ctx.getPhoneNumber) {
        log('phone.unavailable', { credentialMode: mode });
        return failure(errorCode.authSetup);
      }
      const phoneStarted = Date.now();
      log('phone.start', { credentialMode: mode, codeLength: bind.code.length });
      try {
        const phone = await ctx.getPhoneNumber(bind.code);
        const countryCode = String(phone?.countryCode ?? '');
        const hasPurePhoneNumber = typeof phone?.purePhoneNumber === 'string';
        const valid = countryCode === '86' && hasPurePhoneNumber && /^1[3-9]\d{9}$/.test(phone.purePhoneNumber);
        log('phone.response', {
          credentialMode: mode, countryCode, hasPurePhoneNumber, valid,
          durationMs: Date.now() - phoneStarted,
        });
        if (!valid) return failure(errorCode.phoneAuth);
        phone_e164 = '+86' + phone.purePhoneNumber;
      } catch (error) {
        // 区分配置问题、暂时不可用与需要重新授权：三者对用户的下一步完全不同。
        const code = wechatPhoneFailureCode(error);
        logError('phone.error', error, { credentialMode: mode, failure: code, durationMs: Date.now() - phoneStarted });
        return failure(code);
      }
    } else {
      log('phone.skipped', { hasBindObject: Boolean(bind), hasCode: Boolean(bind?.code) });
    }
    try {
      const assertion = signBridgeAssertion({ openid: ctx.openId, appid, unionid: ctx.unionId,
        operation: phone_e164 ? 'bind' : 'session', phone_e164 }, signingKey);
      body = { assertion };
      log('assertion.ready', { operation: phone_e164 ? 'bind' : 'session', durationMs: Date.now() - started });
    } catch (error) {
      logError('assertion.error', error);
      return failure(errorCode.authSetup);
    }
    path = '/api/auth/wechat';
  }

  const upstreamStarted = Date.now();
  log('upstream.start', { path, operation: path === '/api/auth/refresh' ? 'refresh' : body && typeof body === 'object' && 'assertion' in body ? 'exchange' : 'unknown' });
  let response: Awaited<ReturnType<typeof fetch>>;
  try {
    response = await request(origin + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    logError('upstream.error', error, { path, durationMs: Date.now() - upstreamStarted });
    return failure(errorCode.unavailable);
  }
  let reply: Record<string, unknown>;
  try {
    reply = object(await response.json());
  } catch (error) {
    logError('upstream.json', error, { path, status: response.status });
    return failure(errorCode.unavailable);
  }
  if (typeof reply.ok !== 'boolean' || reply.ok !== response.ok) {
    log('upstream.invalid', { path, status: response.status, responseOk: response.ok, replyOk: reply.ok, code: clean(reply.code) });
    return failure(errorCode.unavailable);
  }
  // Credentials never leave the function unparsed: the shape is validated so a malformed upstream reply
  // cannot put the client into a half-authenticated state.
  const data = object(reply.data);
  if (reply.ok && (typeof data.access_token !== 'string' || !Array.isArray(data.permissions))) {
    log('upstream.credentials_invalid', { path, status: response.status });
    return failure(errorCode.unavailable);
  }
  log('upstream.response', {
    path, status: response.status, ok: reply.ok, code: clean(reply.code),
    durationMs: Date.now() - upstreamStarted,
  });
  return reply.ok ? reply : { ...reply, status: response.status };
}
