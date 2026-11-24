// 内置模块也用 require：本文件要保持 CommonJS，任何值级 import 都会让 Node 把它当 ESM。
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
import type {
  CarriersModule, DiagnosticsInput, ErrorsModule, EventsModule, KdniaoModule, Kuaidi100Module, OutboundRequest,
  OutboundTransport, ProviderName, ProviderParse, QueryModule, QueryTracking, RedactModule, ReportDiagnostics,
  RequestModule, TrackingConfig, TrackingResult, Verification,
} from './types.ts';

const { TrackingError } = require('./errors.ts') as ErrorsModule;
const { resolveCarrier } = require('./carriers.ts') as CarriersModule;
const { normalizeEvents } = require('./events.ts') as EventsModule;
const { sanitizeDiagnostics } = require('./redact.ts') as RedactModule;
const { createRequester } = require('./request.ts') as RequestModule;
const kuaidi100 = require('./providers/kuaidi100.ts') as Kuaidi100Module;
const kdniao = require('./providers/kdniao.ts') as KdniaoModule;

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

// http 由集成时注入（云函数出站传输）。传输细节（超时、HTTP 状态、JSON 解码、传输错误映射）
// 集中在 request.ts，本模块只做运单校验、渠道选择与领域结果。
function createTrackingService({
  config, http, clock = () => new Date(), nextRequestId = () => randomUUID(), report = () => {},
}: {
  config: TrackingConfig | null;
  http: OutboundTransport;
  clock?: () => Date;
  nextRequestId?: () => string;
  report?: ReportDiagnostics;
}): QueryTracking {
  const fetchJson = createRequester({ http, timeoutMs: config ? config.timeoutMs : 0 });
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
      const payload = await fetchJson(request);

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
      // 供应商声称有轨迹、但没有任何节点通过时间与文本校验，属于上游数据不可校验；
      // 这与供应商明确答复「无轨迹」不是同一个领域结果，不能显示成暂无轨迹。
      if (!events.length) throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'NO_VALID_TRACE' });

      const result: TrackingResult = {
        outcome: 'FOUND',
        source: 'provider',
        queriedAt,
        lastEventAt: events[0].occurredAt,
        status: parsed.status,
        events,
        requestId,
      };
      notify('tracking_query', diagnostic({ outcome: result.outcome, status: result.status, eventCount: events.length }));
      return result;
    } catch (error) {
      const failure = error instanceof TrackingError
        ? { code: error.code, providerCode: error.providerCode }
        : { code: 'UPSTREAM_ERROR' as const, providerCode: '' };
      notify('tracking_query', diagnostic({ outcome: 'FAILED', code: failure.code, providerCode: failure.providerCode }));
      throw new TrackingError(failure.code, { requestId, providerCode: failure.providerCode });
    }
  };
}

const api: QueryModule = { createTrackingService };

module.exports = api;
