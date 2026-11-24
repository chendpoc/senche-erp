const { createHash } = require('node:crypto') as typeof import('node:crypto');
import type {
  ErrorsModule, Kuaidi100Module, OutboundRequest, ProviderBuildInput, ProviderParse, StatusModule, Kuaidi100Credentials,
} from '../types.ts';

const { TrackingError } = require('../errors.ts') as ErrorsModule;
const { toStatus } = require('../status.ts') as StatusModule;

const PROVIDER = 'kuaidi100';
const ENDPOINT = 'https://poll.kuaidi100.com/poll/query.do';

// 已知的「查询无结果」返回码，只有这类失败可以判为可确认的无轨迹。
const NO_RESULT_CODES = new Set(['500']);

// 快递100 要求 sign = MD5(param + key + customer) 后转大写，param 必须与请求体逐字节一致。
function sign(param: string, key: string, customer: string): string {
  return createHash('md5').update(param + key + customer, 'utf8').digest('hex').toUpperCase();
}

// param 的字段以官方实时查询文档为准：com、num、phone、from、to、resultv2、show、order、lang、
// needCourierInfo。只有 phone 是本适配层会填的核验字段（载体见 carriers.ts），
// 文档没有商家编码字段，京东不需要额外参数。
function buildRequest({ credentials, carrier, trackingNo, verification }: ProviderBuildInput<Kuaidi100Credentials>): OutboundRequest {
  const param = JSON.stringify({
    com: carrier,
    num: trackingNo,
    resultv2: '4',
    ...(verification && verification.phone ? { phone: verification.phone } : {}),
  });
  return {
    url: ENDPOINT,
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded; charset=utf-8',
    body: [
      'customer=' + encodeURIComponent(credentials.customer),
      'sign=' + sign(param, credentials.key, credentials.customer),
      'param=' + encodeURIComponent(param),
    ].join('&'),
  };
}

type Kuaidi100Payload = {
  result?: unknown;
  returnCode?: unknown;
  status?: unknown;
  state?: unknown;
  data?: unknown;
};

function failureCode(payload: Kuaidi100Payload): string {
  if (payload.result === false) return String(payload.returnCode || payload.status || 'UNKNOWN');
  if (!Array.isArray(payload.data) && payload.returnCode !== undefined && String(payload.returnCode) !== '200') {
    return String(payload.returnCode);
  }
  return '';
}

function parse(payload: unknown): ProviderParse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TrackingError('UPSTREAM_ERROR');
  const body = payload as Kuaidi100Payload;
  const code = failureCode(body);
  if (code) {
    if (NO_RESULT_CODES.has(code)) return { outcome: 'NO_TRACE' };
    throw new TrackingError('UPSTREAM_ERROR', { providerCode: code });
  }
  if (!Array.isArray(body.data)) throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_SHAPE' });
  if (!body.data.length) return { outcome: 'NO_TRACE' };
  return {
    outcome: 'FOUND',
    status: toStatus(PROVIDER, body.state),
    rawEvents: body.data.map((item: unknown) => {
      const row = (item || {}) as { ftime?: unknown; time?: unknown; context?: unknown };
      return { time: row.ftime || row.time, description: row.context };
    }),
  };
}

const api: Kuaidi100Module = { PROVIDER, ENDPOINT, sign, buildRequest, parse };

module.exports = api;
