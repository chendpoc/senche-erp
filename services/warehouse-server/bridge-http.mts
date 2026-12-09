type ExchangeResult = { ok: boolean; status?: number; code?: string; data?: unknown };
export type BridgeExchange = (assertion: string) => Promise<ExchangeResult>;

const maxBodyBytes = 16 * 1024;
const jsonHeaders = { 'content-type': 'application/json', 'cache-control': 'no-store' };

// Canonical status/message pairs mirrored from
// cloudfunctions/sencheWarehouse/postgres/shared-rpc.mts (kept inline because
// this module is packed at the Docker context root and cannot import it).
const canonicalFailures = {
  PHONE_REQUIRED: [401, '请授权微信手机号'],
  ACCOUNT_DISABLED: [401, '账号已停用或移除'],
  ALLOWLIST_NOT_FOUND: [401, '手机号未在登录白名单'],
  ALLOWLIST_EXPIRED: [401, '白名单不在有效期内'],
  FORBIDDEN: [403, '账号尚未分配有效角色'],
  UNAUTHORIZED: [401, '登录已失效，请重新登录'],
  IDENTITY_CONFLICT: [409, '手机号或微信已绑定其他成员'],
  AUTH_SETUP: [503, '登录验证未配置'],
  UNAVAILABLE: [503, '暂时无法连接仓库，请重试'],
  PHONE_AUTH: [400, '手机号验证失败，请重新授权'],
} as const;

function reply(status: number, body: Record<string, unknown>, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { ...jsonHeaders, ...extra } });
}

async function readBody(request: Request) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size).toString('utf8');
      size += value.byteLength;
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        return undefined;
      }
      chunks.push(value);
    }
  } catch {
    void reader.cancel().catch(() => {});
    return null;
  } finally {
    reader.releaseLock();
  }
}

export function createBridgeHandler(exchange: BridgeExchange) {
  return async function handleRequest(request: Request): Promise<Response> {
    if (new URL(request.url).pathname !== '/api/auth/wechat') {
      return reply(404, { ok: false, code: 'NOT_FOUND' });
    }
    if (request.method !== 'POST') {
      return reply(405, { ok: false, code: 'METHOD_NOT_ALLOWED' }, { allow: 'POST' });
    }
    if ((request.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() !== 'application/json') {
      return reply(415, { ok: false, code: 'UNSUPPORTED_MEDIA_TYPE' });
    }
    const raw = await readBody(request);
    if (raw === undefined) return reply(413, { ok: false, code: 'PAYLOAD_TOO_LARGE' });
    if (raw === null) return reply(400, { ok: false, code: 'INVALID_REQUEST' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return reply(400, { ok: false, code: 'INVALID_REQUEST' });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)
        || Object.keys(parsed).length !== 1
        || typeof (parsed as { assertion?: unknown }).assertion !== 'string'
        || (parsed as { assertion: string }).assertion.length === 0) {
      return reply(400, { ok: false, code: 'INVALID_REQUEST' });
    }
    let result: ExchangeResult;
    try {
      result = await exchange((parsed as { assertion: string }).assertion);
    } catch {
      return reply(503, { ok: false, code: 'SERVICE_UNAVAILABLE' });
    }
    if (!result || result.ok !== true) {
      const code = result && typeof result.code === 'string' ? result.code : '';
      if (Object.hasOwn(canonicalFailures, code)) {
        const [status, message] = canonicalFailures[code as keyof typeof canonicalFailures];
        return reply(status, { ok: false, code, message });
      }
      const status = result && Number.isInteger(result.status)
        && (result.status as number) >= 400 && (result.status as number) < 600
        ? (result.status as number) : 401;
      return reply(status, { ok: false, code: 'AUTHENTICATION_FAILED' });
    }
    return reply(200, { ok: true, data: result.data ?? null });
  };
}
