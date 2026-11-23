const { randomUUID } = require('node:crypto');
const { TrackingError } = require('./errors');
const { resolveCarrier } = require('./carriers');
const { normalizeEvents } = require('./events');
const { sanitizeDiagnostics } = require('./redact');

const PROVIDERS = {
  kuaidi100: require('./providers/kuaidi100'),
  kdniao: require('./providers/kdniao'),
};

const TIMEOUT_NAMES = new Set(['TimeoutError', 'AbortError']);
const TIMEOUT_CODES = new Set(['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ABORT_ERR']);

function isTimeout(error) {
  if (!error) return false;
  return TIMEOUT_NAMES.has(error.name) || TIMEOUT_CODES.has(error.code);
}

// 传输层超时信号并不可靠（云的 socket 超时可能先返回别的错误），这里再兜一层自己的超时。
function raceTimeout(promise, timeoutMs) {
  if (!(timeoutMs > 0)) return promise;
  let timer;
  const expired = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new TrackingError('UPSTREAM_TIMEOUT')), timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  promise.catch(() => {});
  return Promise.race([promise, expired]).finally(() => clearTimeout(timer));
}

// http 由集成时注入（云函数出站传输），本模块自身不发起网络请求，离线测试不会触达供应商。
function createTrackingService({ config, http, clock = () => new Date(), nextRequestId = () => randomUUID(), report = () => {} } = {}) {
  if (typeof http !== 'function') throw new TypeError('createTrackingService 需要注入 http 传输函数');
  const notify = (stage, fields) => {
    try { report(stage, sanitizeDiagnostics(fields)); } catch (error) { /* 诊断写入失败不影响查询结果 */ }
  };

  return async function queryTracking(parcel, options = {}) {
    const startedAt = Date.now();
    const requestId = nextRequestId();
    const carrierName = String((parcel && parcel.carrier) || '').trim();
    const trackingNo = String((parcel && parcel.trackingNo) || '').trim().replace(/\s/g, '').toUpperCase();
    const verification = (options && options.verification) || {};
    const diagnostic = (fields) => ({
      provider: config && config.provider,
      carrier: carrierName,
      trackingNo,
      requestId,
      durationMs: Date.now() - startedAt,
      ...fields,
    });

    try {
      if (!trackingNo) throw new TrackingError('NO_TRACKING');
      const provider = config && PROVIDERS[config.provider];
      if (!provider || !config.credentials) throw new TrackingError('PROVIDER_NOT_CONFIGURED');
      const carrier = resolveCarrier(config.provider, carrierName);
      if (!carrier) throw new TrackingError('UNSUPPORTED_CARRIER');
      const required = carrier.verification;
      const value = required ? String(verification[required] || '').trim() : '';
      if (required && !value) throw new TrackingError('VERIFICATION_REQUIRED');

      const request = provider.buildRequest({
        credentials: config.credentials,
        carrier: carrier.code,
        trackingNo,
        verification: required ? { [required]: value } : null,
      });
      const response = await raceTimeout(
        Promise.resolve().then(() => http({ ...request, timeoutMs: config.timeoutMs })),
        config.timeoutMs,
      );
      if (!response || typeof response !== 'object') throw new TrackingError('UPSTREAM_ERROR');
      if (Number(response.status) !== 200) {
        throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'HTTP_' + Number(response.status) });
      }
      let payload;
      try {
        payload = JSON.parse(String(response.body || ''));
      } catch (error) {
        throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_JSON' });
      }

      const parsed = provider.parse(payload);
      const queriedAt = clock().toISOString();
      if (parsed.outcome === 'NO_TRACE') {
        const result = { outcome: 'NO_TRACE', source: 'provider', queriedAt, lastEventAt: null, status: 'unknown', events: [], requestId };
        notify('tracking_query', diagnostic({ outcome: result.outcome, status: result.status, eventCount: 0 }));
        return result;
      }
      const events = normalizeEvents(parsed.rawEvents, trackingNo);
      const result = {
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
          code: isTimeout(error) ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_ERROR',
          providerCode: String((error && (error.code || error.name)) || '').slice(0, 20),
        };
      notify('tracking_query', diagnostic({ outcome: 'FAILED', code: failure.code, providerCode: failure.providerCode }));
      throw new TrackingError(failure.code, { requestId, providerCode: failure.providerCode });
    }
  };
}

module.exports = { createTrackingService, raceTimeout, isTimeout };
