// 内置模块也用 require：本文件要保持 CommonJS，任何值级 import 都会让 Node 把它当 ESM。
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
import type {
  CarriersModule, DiagnosticsInput, ErrorsModule, EventsModule, KdniaoModule, Kuaidi100Module, OutboundRequest,
  OutboundTransport, ProviderName, ProviderParse, QueryModule, QueryTracking, RedactModule, ReportDiagnostics,
  TrackingConfig, TrackingResult, Verification,
} from './types.ts';

const { TrackingError } = require('./errors.ts') as ErrorsModule;
const { resolveCarrier } = require('./carriers.ts') as CarriersModule;
const { normalizeEvents } = require('./events.ts') as EventsModule;
const { sanitizeDiagnostics } = require('./redact.ts') as RedactModule;
const kuaidi100 = require('./providers/kuaidi100.ts') as Kuaidi100Module;
const kdniao = require('./providers/kdniao.ts') as KdniaoModule;

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ABORT_ERR']);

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

// 供应商适配器按配置窄化到各自的凭据类型，避免在调度处做强转。
function buildProviderRequest(
  config: TrackingConfig, carrier: string, trackingNo: string, verification: Verification | null,
): OutboundRequest {
  return config.provider === 'kdniao'
    ? kdniao.buildRequest({ credentials: config.credentials, carrier, trackingNo, verification })
    : kuaidi100.buildRequest({ credentials: config.credentials, carrier, trackingNo, verification });
}

function parsePayload(provider: ProviderName, payload: unknown): ProviderParse {
  return provider === 'kdniao' ? kdniao.parse(payload) : kuaidi100.parse(payload);
}

// http 由集成时注入（云函数出站传输），本模块自身不发起网络请求，离线测试不会触达供应商。
function createTrackingService({
  config, http, clock = () => new Date(), nextRequestId = () => randomUUID(), report = () => {},
}: {
  config: TrackingConfig | null;
  http: OutboundTransport;
  clock?: () => Date;
  nextRequestId?: () => string;
  report?: ReportDiagnostics;
}): QueryTracking {
  if (typeof http !== 'function') throw new TypeError('createTrackingService 需要注入 http 传输函数');
  const notify = (stage: string, fields: DiagnosticsInput) => {
    try {
      report(stage, sanitizeDiagnostics(fields));
    } catch (error) {
      // 诊断写入失败不影响查询结果
    }
  };

  return async function queryTracking(parcel, options = {}): Promise<TrackingResult> {
    const startedAt = Date.now();
    const requestId = nextRequestId();
    const carrierName = String((parcel && parcel.carrier) || '').trim();
    const trackingNo = String((parcel && parcel.trackingNo) || '').trim().replace(/\s/g, '').toUpperCase();
    const verification = (options && options.verification) || {};
    const diagnostic = (fields: DiagnosticsInput): DiagnosticsInput => ({
      provider: config ? config.provider : '',
      carrier: carrierName,
      trackingNo,
      requestId,
      durationMs: Date.now() - startedAt,
      ...fields,
    });

    try {
      if (!trackingNo) throw new TrackingError('NO_TRACKING');
      const provider = config && config.provider;
      if (!provider || !config.credentials) throw new TrackingError('PROVIDER_NOT_CONFIGURED');
      const carrier = resolveCarrier(provider, carrierName);
      if (!carrier) throw new TrackingError('UNSUPPORTED_CARRIER');
      const required = carrier.verification;
      const value = required ? String(verification[required] || '').trim() : '';
      if (required && !value) throw new TrackingError('VERIFICATION_REQUIRED');

      const request = buildProviderRequest(config, carrier.code, trackingNo, required ? { [required]: value } : null);
      const response = await raceTimeout(
        Promise.resolve().then(() => http({ ...request, timeoutMs: config.timeoutMs })),
        config.timeoutMs,
      );
      if (!response || typeof response !== 'object') throw new TrackingError('UPSTREAM_ERROR');
      if (Number(response.status) !== 200) {
        throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'HTTP_' + Number(response.status) });
      }
      let payload: unknown;
      try {
        payload = JSON.parse(String(response.body || ''));
      } catch (error) {
        throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_JSON' });
      }

      const parsed = parsePayload(provider, payload);
      const queriedAt = clock().toISOString();
      if (parsed.outcome === 'NO_TRACE') {
        const result: TrackingResult = {
          outcome: 'NO_TRACE', source: 'provider', queriedAt, lastEventAt: null, status: 'unknown', events: [], requestId,
        };
        notify('tracking_query', diagnostic({ outcome: result.outcome, status: result.status, eventCount: 0 }));
        return result;
      }
      const events = normalizeEvents(parsed.rawEvents, trackingNo);
      const result: TrackingResult = {
        outcome: events.length ? 'FOUND' : 'NO_TRACE',
        source: 'provider',
        queriedAt,
        lastEventAt: events.length ? events[0].occurredAt : null,
        status: events.length ? parsed.status : 'unknown',
        events,
        requestId,
      };
      notify('tracking_query', diagnostic({ outcome: result.outcome, status: result.status, eventCount: events.length }));
      return result;
    } catch (error) {
      const failure = error instanceof TrackingError
        ? { code: error.code, providerCode: error.providerCode }
        : {
          code: isTimeout(error) ? 'UPSTREAM_TIMEOUT' as const : 'UPSTREAM_ERROR' as const,
          providerCode: String(
            (error && ((error as { code?: unknown }).code || (error as { name?: unknown }).name)) || '',
          ).slice(0, 20),
        };
      notify('tracking_query', diagnostic({ outcome: 'FAILED', code: failure.code, providerCode: failure.providerCode }));
      throw new TrackingError(failure.code, { requestId, providerCode: failure.providerCode });
    }
  };
}

const api: QueryModule = { createTrackingService, raceTimeout, isTimeout };

module.exports = api;
