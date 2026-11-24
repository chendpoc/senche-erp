// 物流查询适配层的唯一入口。接线批次之后由 handler.js 通过注入使用，见 docs/logistics-tracking-adapter.md。
import type {
  CarriersModule, ConfigModule, ErrorsModule, EventsModule, LimiterModule, QueryModule, RedactModule, StatusModule,
  TrackingFacade,
} from './types.ts';

const { CODES, MESSAGES, TrackingError } = require('./errors.ts') as ErrorsModule;
const { CARRIERS, resolveCarrier } = require('./carriers.ts') as CarriersModule;
const { LABELS } = require('./status.ts') as StatusModule;
const { normalizeEvents } = require('./events.ts') as EventsModule;
const { maskPhones, maskTracking, maskText, sanitizeDiagnostics } = require('./redact.ts') as RedactModule;
const { readTrackingConfig, ENV } = require('./config.ts') as ConfigModule;
const { createTrackingService } = require('./query.ts') as QueryModule;
const { LIMITS, readTrackingQuota, admitTrackingQuery } = require('./limiter.ts') as LimiterModule;

const api: TrackingFacade = {
  CODES,
  MESSAGES,
  LABELS,
  CARRIERS,
  ENV,
  TrackingError,
  readTrackingConfig,
  createTrackingService,
  LIMITS,
  readTrackingQuota,
  admitTrackingQuery,
  resolveCarrier,
  normalizeEvents,
  maskPhones,
  maskTracking,
  maskText,
  sanitizeDiagnostics,
};

module.exports = api;
