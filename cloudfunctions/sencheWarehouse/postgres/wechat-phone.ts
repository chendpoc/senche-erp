/**
 * 微信手机号服务端模块：官方 HTTPS 路线。
 *
 * 云调用 `cloud.openapi.phonenumber.getPhoneNumber` 在当前 CloudBase V2 运行时拿不到可用的微信
 * OpenAPI 凭据（-501001 INVALID_ACCESS_TOKEN），因此这里改用 AppID + AppSecret 直接调用微信服务端
 * 接口。它只替换「用 code 换手机号」这一段，桥接 assertion、CloudRun 与 PostgreSQL 的信任模型不变。
 *
 * - 凭据走 stable_token 普通模式：有效期内重复调用不会轮换 token，适合多实例 Serverless。
 * - access_token 按 expires_in 在实例内缓存并提前刷新；并发授权共用同一次取凭据请求。
 * - 手机号 code 只能消费一次：只有「凭据被拒」这类尚未消费 code 的错误才换凭据再提交一次，
 *   网络超时等结果不明的失败一律不重试，交给用户重新授权。
 * - 日志只记录阶段、错误码、布尔值与耗时，不记录 AppSecret、access_token、手机号或授权 code。
 */
const TOKEN_URL = 'https://api.weixin.qq.com/cgi-bin/stable_token';
const PHONE_URL = 'https://api.weixin.qq.com/wxa/business/getuserphonenumber';
const REQUEST_TIMEOUT_MS = 8000;
const REFRESH_MARGIN_MS = 300_000;
const MAX_TOKEN_LIFETIME_MS = 86_400_000;
const MAX_CODE_LENGTH = 1024;
// 凭据被拒时微信不会消费 code，可以换新凭据再提交一次；其余错误一律不重试。
const CREDENTIAL_REJECTED = new Set([40001, 42001]);
// 取凭据阶段的配置类错误属于部署问题，不应提示用户重新授权，也不应无意义重试。
// 40164 是接口 IP 白名单：CloudBase V2 没有固定出口 IP，出现该错误说明微信侧开了白名单。
const TOKEN_SETUP_ERRORS = new Set([40002, 40013, 40125, 40164, 41002, 41004]);

export type WechatPhoneStage = 'setup' | 'input' | 'token' | 'phone' | 'response' | 'network';
export type WechatPhoneInfo = { countryCode: string; purePhoneNumber: string };
export type WechatPhoneFailureCode = 'AUTH_SETUP' | 'UNAVAILABLE' | 'PHONE_AUTH';
export type WechatPhoneLog = (stage: string, details: Record<string, unknown>) => void;
export type WechatPhoneOptions = {
  appId: string;
  /** 字符串或读取函数：与 cloudSettings 一致，凭据在用到的时刻才读。 */
  appSecret?: string | (() => string | undefined);
  request?: typeof fetch;
  now?: () => number;
  log?: WechatPhoneLog;
};
export type WechatPhoneService = { getPhoneNumber(code: string): Promise<WechatPhoneInfo> };

export class WechatPhoneError extends Error {
  readonly stage: WechatPhoneStage;
  readonly errcode?: number;
  readonly code: string;
  constructor(stage: WechatPhoneStage, errcode?: number) {
    super('wechat phone ' + stage + (errcode === undefined ? '' : ' ' + errcode));
    this.name = 'WechatPhoneError';
    this.stage = stage;
    this.code = 'WECHAT_' + stage.toUpperCase() + (errcode === undefined ? '' : '_' + errcode);
    if (errcode !== undefined) this.errcode = errcode;
  }
}

const object = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const numberOf = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;
const textOf = (value: unknown) => (typeof value === 'string' ? value : '');

/** 把模块错误归类成客户端可读的结果码：配置问题、暂时不可用、需要用户重新授权。 */
export function wechatPhoneFailureCode(error: unknown): WechatPhoneFailureCode {
  const stage = textOf(object(error).stage);
  const errcode = numberOf(object(error).errcode);
  if (stage === 'setup') return 'AUTH_SETUP';
  if (stage === 'token')
    return errcode !== undefined && TOKEN_SETUP_ERRORS.has(errcode) ? 'AUTH_SETUP' : 'UNAVAILABLE';
  if (stage === 'network') return 'UNAVAILABLE';
  // 未知来源的错误按「重新授权」处理，与既有调用方的行为一致。
  return 'PHONE_AUTH';
}

export function createWechatPhoneService(options: WechatPhoneOptions): WechatPhoneService {
  const request = options.request ?? fetch;
  const now = options.now ?? Date.now;
  const log = options.log ?? (() => {});
  const appId = textOf(options.appId);
  const readSecret = () =>
    textOf(typeof options.appSecret === 'function' ? options.appSecret() : options.appSecret);
  let cached: { token: string; refreshAt: number } | undefined;
  let pending: Promise<string> | undefined;

  async function post(url: string, body: unknown, stage: WechatPhoneStage) {
    let response: Response;
    try {
      response = await request(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new WechatPhoneError('network');
    }
    if (!response.ok) throw new WechatPhoneError(stage);
    try {
      return object(await response.json());
    } catch {
      throw new WechatPhoneError(stage);
    }
  }

  async function issueToken(secret: string): Promise<string> {
    const started = now();
    log('token.request', {});
    // 普通模式：有效期内重复调用不轮换 token，多实例各取一次也不会互相作废。
    const body = await post(
      TOKEN_URL,
      { grant_type: 'client_credential', appid: appId, secret, force_refresh: false },
      'token',
    );
    const errcode = numberOf(body.errcode);
    if (errcode !== undefined && errcode !== 0) throw new WechatPhoneError('token', errcode);
    const token = textOf(body.access_token);
    const expiresIn = numberOf(body.expires_in);
    if (token.length < 16 || token.length > 1024 || expiresIn === undefined || expiresIn <= 0)
      throw new WechatPhoneError('token');
    const lifetime = Math.min(expiresIn * 1000, MAX_TOKEN_LIFETIME_MS);
    cached = { token, refreshAt: now() + lifetime - Math.min(REFRESH_MARGIN_MS, lifetime / 2) };
    log('token.ready', { expiresIn, durationMs: now() - started });
    return token;
  }

  function accessToken(secret: string): Promise<string> {
    if (cached && now() < cached.refreshAt) {
      log('token.cached', {});
      return Promise.resolve(cached.token);
    }
    if (pending) return pending;
    const flight = issueToken(secret);
    pending = flight;
    const release = () => {
      if (pending === flight) pending = undefined;
    };
    flight.then(release, release);
    return flight;
  }

  async function readPhone(code: string, secret: string) {
    const token = await accessToken(secret);
    return post(PHONE_URL + '?access_token=' + encodeURIComponent(token), { code }, 'phone');
  }

  async function getPhoneNumber(code: string): Promise<WechatPhoneInfo> {
    if (typeof code !== 'string' || !code || code.length > MAX_CODE_LENGTH)
      throw new WechatPhoneError('input');
    const secret = readSecret();
    if (!appId || !secret) {
      log('setup.missing', { appId: Boolean(appId), appSecret: Boolean(secret) });
      throw new WechatPhoneError('setup');
    }
    const started = now();
    log('phone.start', { codeLength: code.length });
    try {
      let body = await readPhone(code, secret);
      let errcode = numberOf(body.errcode);
      if (errcode !== undefined && CREDENTIAL_REJECTED.has(errcode)) {
        // 凭据被拒时 code 尚未被消费：丢弃缓存换新凭据，只再提交一次。
        cached = undefined;
        pending = undefined;
        log('phone.credential_rejected', { errcode });
        body = await readPhone(code, secret);
        errcode = numberOf(body.errcode);
      }
      if (errcode !== undefined && errcode !== 0) throw new WechatPhoneError('phone', errcode);
      const info = object(body.phone_info);
      const countryCode = textOf(info.countryCode);
      const purePhoneNumber = textOf(info.purePhoneNumber);
      const watermarkMatches = textOf(object(info.watermark).appid) === appId;
      log('phone.response', {
        hasCountryCode: Boolean(countryCode),
        hasPurePhoneNumber: Boolean(purePhoneNumber),
        watermarkMatches,
        durationMs: now() - started,
      });
      if (!countryCode || !purePhoneNumber || !watermarkMatches) throw new WechatPhoneError('response');
      return { countryCode, purePhoneNumber };
    } catch (error) {
      const failure = object(error);
      log('phone.error', {
        stage: textOf(failure.stage) || 'unknown',
        ...(numberOf(failure.errcode) === undefined ? {} : { errcode: numberOf(failure.errcode) }),
        durationMs: now() - started,
      });
      throw error;
    }
  }

  return { getPhoneNumber };
}
