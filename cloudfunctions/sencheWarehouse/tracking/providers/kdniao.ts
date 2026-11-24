const { createHash } = require('node:crypto') as typeof import('node:crypto');
import type {
  ErrorsModule, KdniaoCredentials, KdniaoModule, OutboundRequest, ProviderBuildInput, ProviderParse, StatusModule,
} from '../types.ts';

const { TrackingError } = require('../errors.ts') as ErrorsModule;
const { toStatus, isNoTraceState } = require('../status.ts') as StatusModule;

const PROVIDER = 'kdniao';
const ENDPOINT = 'https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx';
const REQUEST_TYPE = '8002';

// 供应商用「无轨迹」类原因说明暂时查不到数据，只有这类失败可以判为可确认的无轨迹。
const NO_TRACE_REASON = /无轨迹|暂无轨迹|无数据|无结果|没有查询到/;

// 快递鸟签名：DataSign = Base64(MD5(RequestData + AppKey))。
// 官方 8002 文档写的是「请求内容(未编码)」，现实现按官方 Demo 的常见写法签 URL 编码后的
// RequestData；两种读法的结果不同，必须用沙箱凭据核对后才算验证（见文档「未验项」）。
function sign(encodedRequestData: string, appKey: string): string {
  return createHash('md5').update(encodedRequestData + appKey, 'utf8').digest('base64');
}

// CustomerName 是快递鸟的核验载体：京东（JD）填商家编码（青龙配送编码，9 位数字＋1 位字母），
// 顺丰（SF）且单号非快递鸟渠道返回时填手机号后四位，其他承运商不填。
function buildRequest({ credentials, carrier, trackingNo, verification }: ProviderBuildInput<KdniaoCredentials>): OutboundRequest {
  const data: { ShipperCode: string; LogisticCode: string; CustomerName?: string } = {
    ShipperCode: carrier,
    LogisticCode: trackingNo,
  };
  if (verification && verification.phone) data.CustomerName = String(verification.phone).slice(-4);
  if (verification && verification.customer) data.CustomerName = verification.customer;
  const encoded = encodeURIComponent(JSON.stringify(data));
  return {
    url: ENDPOINT,
    method: 'POST',
    contentType: 'application/x-www-form-urlencoded; charset=utf-8',
    body: [
      'RequestData=' + encoded,
      'EBusinessID=' + encodeURIComponent(credentials.eBusinessId),
      'RequestType=' + REQUEST_TYPE,
      'DataSign=' + encodeURIComponent(sign(encoded, credentials.appKey)),
      'DataType=2',
    ].join('&'),
  };
}

type KdniaoPayload = {
  Success?: unknown;
  Reason?: unknown;
  ReasonCode?: unknown;
  State?: unknown;
  Traces?: unknown;
};

function parse(payload: unknown): ProviderParse {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TrackingError('UPSTREAM_ERROR');
  const body = payload as KdniaoPayload;
  const traces = Array.isArray(body.Traces) ? body.Traces : null;
  if (body.Success !== true && body.Success !== 'true') {
    const reason = String(body.Reason || '');
    if (NO_TRACE_REASON.test(reason)) return { outcome: 'NO_TRACE' };
    throw new TrackingError('UPSTREAM_ERROR', { providerCode: String(body.ReasonCode || '').slice(0, 20) });
  }
  if (!traces) throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_SHAPE' });
  if (!traces.length || isNoTraceState(PROVIDER, body.State)) return { outcome: 'NO_TRACE' };
  return {
    outcome: 'FOUND',
    status: toStatus(PROVIDER, body.State),
    rawEvents: traces.map((item: unknown) => {
      const row = (item || {}) as { AcceptTime?: unknown; AcceptStation?: unknown };
      return { time: row.AcceptTime, description: row.AcceptStation };
    }),
  };
}

const api: KdniaoModule = { PROVIDER, ENDPOINT, REQUEST_TYPE, sign, buildRequest, parse };

module.exports = api;
