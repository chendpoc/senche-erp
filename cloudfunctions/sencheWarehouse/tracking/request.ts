// 物流请求层：出站、超时、HTTP 状态检查、JSON 解码与传输错误映射都集中在这里。
// 查询模块只拿解码后的报文，不关心传输细节；签名与参数编码仍留在各供应商适配器。
import type {
  ErrorsModule, JsonFetcher, OutboundRequest, OutboundResponse, OutboundTransport, RequestModule,
} from './types.ts';

const { TrackingError } = require('./errors.ts') as ErrorsModule;

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ABORT_ERR']);
const MAX_PROVIDER_CODE = 20;

function isTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;
  return TIMEOUT_NAMES.has(String(name)) || TIMEOUT_CODES.has(String(code));
}

// 传输层超时信号并不可靠（云的 socket 超时可能先返回别的错误），这里再兜一层自己的超时。
function raceTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!(timeoutMs > 0)) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new TrackingError('UPSTREAM_TIMEOUT')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  promise.catch(() => {});
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

// 传输层原始错误只留错误码或错误名，截断后作为 providerCode 进脱敏诊断。
function transportCode(error: unknown): string {
  return String(
    (error && ((error as { code?: unknown }).code || (error as { name?: unknown }).name)) || '',
  ).slice(0, MAX_PROVIDER_CODE);
}

// http 由集成时注入（云函数出站传输），本层不自己建连接，离线测试不会触达供应商。
function createRequester({ http, timeoutMs = 0 }: {
  http: OutboundTransport;
  timeoutMs?: number;
}): JsonFetcher {
  if (typeof http !== 'function') throw new TypeError('createRequester 需要注入 http 传输函数');

  return async function fetchJson(request: OutboundRequest): Promise<unknown> {
    let response: OutboundResponse;
    try {
      response = await raceTimeout(
        Promise.resolve().then(() => http({ ...request, timeoutMs: timeoutMs > 0 ? timeoutMs : request.timeoutMs })),
        timeoutMs,
      );
    } catch (error) {
      if (error instanceof TrackingError) throw error;
      throw new TrackingError(isTimeout(error) ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR', {
        providerCode: transportCode(error),
      });
    }
    if (!response || typeof response !== 'object') throw new TrackingError('UPSTREAM_ERROR');
    if (Number(response.status) !== 200) {
      throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'HTTP_' + Number(response.status) });
    }
    try {
      return JSON.parse(String(response.body || ''));
    } catch (error) {
      throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_JSON' });
    }
  };
}

const api: RequestModule = { createRequester, raceTimeout, isTimeout };

module.exports = api;
