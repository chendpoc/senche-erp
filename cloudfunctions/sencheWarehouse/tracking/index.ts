// 物流查询适配层的唯一入口。本批次只交付离线适配层，尚未被 handler.js 引用；
// 接线方式与未完成项见 docs/logistics-tracking-adapter.md。
import type {
  CarriersModule, ConfigModule, ErrorsModule, EventsModule, QueryModule, RedactModule, StatusModule, TrackingFacade,
} from './types.ts';

const { CODES, MESSAGES, TrackingError } = require('./errors.ts') as ErrorsModule;
const { CARRIERS, resolveCarrier } = require('./carriers.ts') as CarriersModule;
const { LABELS } = require('./status.ts') as StatusModule;
const { normalizeEvents } = require('./events.ts') as EventsModule;
const { maskPhones, maskTracking, maskText, sanitizeDiagnostics } = require('./redact.ts') as RedactModule;
const { readTrackingConfig, ENV } = require('./config.ts') as ConfigModule;
const { createTrackingService } = require('./query.ts') as QueryModule;

const api: TrackingFacade = {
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

module.exports = api;
