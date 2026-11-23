const { createHash } = require('node:crypto');
const { TrackingError } = require('../errors');
const { toStatus, isNoTraceState } = require('../status');

const PROVIDER = 'kdniao';
const ENDPOINT = 'https://api.kdniao.com/Ebusiness/EbusinessOrderHandle.aspx';
const REQUEST_TYPE = '8002';

// 供应商用「无轨迹」类原因说明暂时查不到数据，只有这类失败可以判为可确认的无轨迹。
const NO_TRACE_REASON = /无轨迹|暂无轨迹|无数据|无结果|没有查询到/;

// 快递鸟签名：DataSign = Base64(MD5(RequestData + AppKey))，签约对象是 URL 编码后的 RequestData。
function sign(encodedRequestData, appKey) {
  return createHash('md5').update(encodedRequestData + appKey, 'utf8').digest('base64');
}

function buildRequest({ credentials, carrier, trackingNo, verification }) {
  const data = { ShipperCode: carrier, LogisticCode: trackingNo };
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

function parse(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TrackingError('UPSTREAM_ERROR');
  const traces = Array.isArray(payload.Traces) ? payload.Traces : null;
  if (payload.Success !== true && payload.Success !== 'true') {
    const reason = String(payload.Reason || '');
    if (NO_TRACE_REASON.test(reason)) return { outcome: 'NO_TRACE' };
    throw new TrackingError('UPSTREAM_ERROR', { providerCode: String(payload.ReasonCode || '').slice(0, 20) });
  }
  if (!traces) throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_SHAPE' });
  if (!traces.length || isNoTraceState(PROVIDER, payload.State)) return { outcome: 'NO_TRACE' };
  return {
    outcome: 'FOUND',
    status: toStatus(PROVIDER, payload.State),
    rawEvents: traces.map((item) => ({ time: item && item.AcceptTime, description: item && item.AcceptStation })),
  };
}

module.exports = { PROVIDER, ENDPOINT, REQUEST_TYPE, sign, buildRequest, parse };
