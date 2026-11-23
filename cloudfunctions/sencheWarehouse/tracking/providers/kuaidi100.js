const { createHash } = require('node:crypto');
const { TrackingError } = require('../errors');
const { toStatus } = require('../status');

const PROVIDER = 'kuaidi100';
const ENDPOINT = 'https://poll.kuaidi100.com/poll/query.do';

// 已知的「查询无结果」返回码，只有这类失败可以判为可确认的无轨迹。
const NO_RESULT_CODES = new Set(['500']);

// 快递100 要求 sign = MD5(param + key + customer) 后转大写，param 必须与请求体逐字节一致。
function sign(param, key, customer) {
  return createHash('md5').update(param + key + customer, 'utf8').digest('hex').toUpperCase();
}

function buildRequest({ credentials, carrier, trackingNo, verification }) {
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

function failureCode(payload) {
  if (payload.result === false) return String(payload.returnCode || payload.status || 'UNKNOWN');
  if (!Array.isArray(payload.data) && payload.returnCode !== undefined && String(payload.returnCode) !== '200') {
    return String(payload.returnCode);
  }
  return '';
}

function parse(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TrackingError('UPSTREAM_ERROR');
  const code = failureCode(payload);
  if (code) {
    if (NO_RESULT_CODES.has(code)) return { outcome: 'NO_TRACE' };
    throw new TrackingError('UPSTREAM_ERROR', { providerCode: code });
  }
  if (!Array.isArray(payload.data)) throw new TrackingError('UPSTREAM_ERROR', { providerCode: 'BAD_SHAPE' });
  if (!payload.data.length) return { outcome: 'NO_TRACE' };
  return {
    outcome: 'FOUND',
    status: toStatus(PROVIDER, payload.state),
    rawEvents: payload.data.map((item) => ({
      time: item && (item.ftime || item.time),
      description: item && item.context,
    })),
  };
}

module.exports = { PROVIDER, ENDPOINT, sign, buildRequest, parse };
