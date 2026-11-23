// 物流查询适配层的唯一入口。本批次只交付离线适配层，尚未被 handler.js 引用；
// 接线方式与未完成项见 docs/logistics-tracking-adapter.md。
const { CODES, MESSAGES, TrackingError } = require('./errors');
const { CARRIERS, resolveCarrier } = require('./carriers');
const { LABELS } = require('./status');
const { normalizeEvents } = require('./events');
const { maskPhones, maskTracking, maskText, sanitizeDiagnostics } = require('./redact');
const { readTrackingConfig, ENV } = require('./config');
const { createTrackingService } = require('./query');

module.exports = {
  CODES,
  MESSAGES,
  LABELS,
  CARRIERS,
  ENV,
  TrackingError,
  readTrackingConfig,
  createTrackingService,
  resolveCarrier,
  normalizeEvents,
  maskPhones,
  maskTracking,
  maskText,
  sanitizeDiagnostics,
};
