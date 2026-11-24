import type { ErrorsModule, TrackingCode, TrackingErrorLike, TrackingErrorOptions } from './types.ts';

// 物流查询的业务错误码，与方案评审稿一致。客户端只看到 code、message 和 requestId。
const CODES: Record<TrackingCode, TrackingCode> = {
  NO_TRACKING: 'NO_TRACKING',
  UNSUPPORTED_CARRIER: 'UNSUPPORTED_CARRIER',
  VERIFICATION_REQUIRED: 'VERIFICATION_REQUIRED',
  PROVIDER_NOT_CONFIGURED: 'PROVIDER_NOT_CONFIGURED',
  UPSTREAM_TIMEOUT: 'UPSTREAM_TIMEOUT',
  UPSTREAM_ERROR: 'UPSTREAM_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  PROVIDER_QUOTA: 'PROVIDER_QUOTA',
  LIMITER_UNAVAILABLE: 'LIMITER_UNAVAILABLE',
};

const MESSAGES: Record<TrackingCode, string> = {
  NO_TRACKING: '未填写运单号',
  UNSUPPORTED_CARRIER: '暂不支持该承运商',
  VERIFICATION_REQUIRED: '缺少承运商要求的核验信息',
  PROVIDER_NOT_CONFIGURED: '物流服务尚未开通',
  UPSTREAM_TIMEOUT: '物流服务响应超时，请稍后重试',
  UPSTREAM_ERROR: '物流服务暂时不可用，请稍后重试',
  RATE_LIMITED: '查询过于频繁，请稍后再试',
  PROVIDER_QUOTA: '物流查询额度已用尽，请稍后再试',
  LIMITER_UNAVAILABLE: '物流查询额度暂不可用，请稍后重试',
};

// message 固定取本地文案，不接受供应商原始报文，避免把上游内容或个人信息透传给客户端。
class TrackingError extends Error implements TrackingErrorLike {
  code: TrackingCode;
  requestId: string;
  providerCode: string;
  cause?: unknown;

  constructor(code: TrackingCode, { requestId = '', providerCode = '', cause }: TrackingErrorOptions = {}) {
    super(MESSAGES[code] ? MESSAGES[code] : MESSAGES.UPSTREAM_ERROR);
    this.name = 'TrackingError';
    this.code = MESSAGES[code] ? code : 'UPSTREAM_ERROR';
    this.requestId = requestId;
    this.providerCode = providerCode;
    if (cause) this.cause = cause;
  }
}

const api: ErrorsModule = { CODES, MESSAGES, TrackingError };

module.exports = api;
