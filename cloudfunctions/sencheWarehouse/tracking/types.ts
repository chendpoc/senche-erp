/**
 * 物流查询适配层的类型契约（CDPF-26）。
 *
 * 本文件只声明类型，不产生运行时代码。各模块用 `import type` 引用它：Node 的类型剥离
 * 会整条删掉这类语句，模块本身仍是 CommonJS（仓库现有 `components/sample-qr/index.ts`
 * 与 `tests/sample-qr.test.ts` 用的是同一套写法）。因此这里可以自由使用 `export`，
 * 但任何模块都不得在运行时 `require` 本文件。
 */

export type ProviderName = 'kuaidi100' | 'kdniao';

/** 供应商要求的面单核验字段：手机号，或商家编码（京东青龙编码）。 */
export type VerificationField = 'phone' | 'customer';

/** 归一化状态。与仓储进度是两条独立展示口径，不写入 samples.status。 */
export type TrackingStatus =
  | 'picked_up'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'exception'
  | 'returned'
  | 'unknown';

export type TrackingCode =
  | 'NO_TRACKING'
  | 'UNSUPPORTED_CARRIER'
  | 'VERIFICATION_REQUIRED'
  | 'PROVIDER_NOT_CONFIGURED'
  | 'UPSTREAM_TIMEOUT'
  | 'UPSTREAM_ERROR'
  | 'RATE_LIMITED'
  | 'PROVIDER_QUOTA'
  | 'LIMITER_UNAVAILABLE';

export type TrackingOutcome = 'FOUND' | 'NO_TRACE';

export interface Kuaidi100Credentials {
  customer: string;
  key: string;
}

export interface KdniaoCredentials {
  eBusinessId: string;
  appKey: string;
}

/** 配置按供应商区分凭据形状，调度处可直接窄化，不必强转。 */
export type TrackingConfig =
  | { provider: 'kuaidi100'; credentials: Kuaidi100Credentials; timeoutMs: number }
  | { provider: 'kdniao'; credentials: KdniaoCredentials; timeoutMs: number };

/** 服务端环境变量；只有云函数进程可读，客户端与日志都拿不到。 */
export type TrackingEnvironment = Record<string, string | undefined>;

export interface Verification {
  phone?: string;
  customer?: string;
}

export interface TrackingEvent {
  occurredAt: string;
  description: string;
}

/** 成功回包只含白名单字段；失败一律走 TrackingError。 */
export interface TrackingResult {
  outcome: TrackingOutcome;
  source: 'provider';
  queriedAt: string;
  lastEventAt: string | null;
  status: TrackingStatus;
  events: TrackingEvent[];
  requestId: string;
}

export interface OutboundRequest {
  url: string;
  method: string;
  contentType: string;
  body: string;
  timeoutMs?: number;
}

export interface OutboundResponse {
  status: number;
  body: string;
}

/** 出站传输由集成时注入；适配层自身不发网络请求。 */
export type OutboundTransport = (request: OutboundRequest) => Promise<OutboundResponse> | OutboundResponse;

export interface RawEvent {
  time: unknown;
  description: unknown;
}

/** 供应商回包解析结果：明确无轨迹，或带状态与原始轨迹节点。 */
export type ProviderParse =
  | { outcome: 'NO_TRACE' }
  | { outcome: 'FOUND'; status: TrackingStatus; rawEvents: RawEvent[] };

export interface ProviderBuildInput<Credentials> {
  credentials: Credentials;
  carrier: string;
  trackingNo: string;
  verification: Verification | null;
}

export interface Diagnostics {
  provider: string;
  carrier: string;
  trackingNo: string;
  requestId: string;
  outcome: string;
  status: string;
  code: string;
  providerCode: string;
  eventCount: number;
  durationMs: number;
}

export type DiagnosticsInput = Partial<Record<keyof Diagnostics, unknown>>;

export interface TrackingErrorLike extends Error {
  code: TrackingCode;
  requestId: string;
  providerCode: string;
}

export interface TrackingErrorOptions {
  requestId?: string;
  providerCode?: string;
  cause?: unknown;
}

export type TrackingErrorConstructor = new (code: TrackingCode, options?: TrackingErrorOptions) => TrackingErrorLike;

export type ReportDiagnostics = (stage: string, fields: Diagnostics) => void;

export type QueryTracking = (
  parcel: { carrier?: unknown; trackingNo?: unknown } | null | undefined,
  options?: { verification?: Verification | null },
) => Promise<TrackingResult>;

export interface TrackingServiceOptions {
  config: TrackingConfig | null;
  http: OutboundTransport;
  clock?: () => Date;
  nextRequestId?: () => string;
  report?: ReportDiagnostics;
}

export interface Carrier {
  name: string;
  codes: Partial<Record<ProviderName, string>>;
}

export interface CarrierMatch {
  name: string;
  code: string;
  verification: VerificationField | null;
}

export interface ErrorsModule {
  CODES: Record<TrackingCode, TrackingCode>;
  MESSAGES: Record<TrackingCode, string>;
  TrackingError: TrackingErrorConstructor;
}

export interface CarriersModule {
  CARRIERS: Carrier[];
  VERIFICATION: Partial<Record<ProviderName, Record<string, VerificationField>>>;
  resolveCarrier(provider: ProviderName, name: unknown): CarrierMatch | null;
}

export interface StatusModule {
  LABELS: Record<TrackingStatus, string>;
  toStatus(provider: ProviderName, state: unknown): TrackingStatus;
  isNoTraceState(provider: ProviderName, state: unknown): boolean;
}

export interface EventsModule {
  toIso(local: unknown): string;
  normalizeEvents(rawEvents: unknown, trackingNo: unknown): TrackingEvent[];
}

export interface RedactModule {
  maskPhones(value: unknown): string;
  maskTracking(value: unknown): string;
  maskText(value: unknown, trackingNo: unknown): string;
  sanitizeDiagnostics(input?: DiagnosticsInput): Diagnostics;
}

export interface ConfigModule {
  ENV: Record<string, string>;
  DEFAULT_TIMEOUT_MS: number;
  MIN_TIMEOUT_MS: number;
  MAX_TIMEOUT_MS: number;
  readTrackingConfig(env: TrackingEnvironment | null | undefined): TrackingConfig | null;
}

/** 物流请求层的出站结果：已通过 HTTP 状态检查并解码成 JSON 的报文。 */
export type JsonFetcher = (request: OutboundRequest) => Promise<unknown>;

export interface RequestModule {
  createRequester(options: { http: OutboundTransport; timeoutMs?: number }): JsonFetcher;
  raceTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T>;
  isTimeout(error: unknown): boolean;
}

/** 查询编排只管运单校验、渠道选择与领域结果；传输、超时和解码在请求层。 */
export interface QueryModule {
  createTrackingService(options: TrackingServiceOptions): QueryTracking;
}

/**
 * 跨实例额度与同票租约。记录写在独立的额度文档里（不是仓库文档），由 `quota-store.ts`
 * 用同一份文档的 revision CAS 提交，因此每个实例看到的是同一份额度，
 * 又不与仓库写入抢同一份文档。时间是毫秒时间戳。
 */
export interface TrackingLease {
  /** 租约到期时刻；到期前同一票不再出站。 */
  until: number;
}

export interface TrackingMemberWindow {
  /** 计数窗口起点。 */
  from: number;
  /** 窗口内已放行的查询次数。 */
  count: number;
}

/** 供应商总额度计数：跨日/跨月自动归零，与租约、成员窗口在同一次 CAS 里递增。 */
export interface TrackingProviderUsage {
  /** UTC 日期 `YYYY-MM-DD`；与当前日期不同即视为当天还没有调用。 */
  day: string;
  dayCount: number;
  /** UTC 年月 `YYYY-MM`。 */
  month: string;
  monthCount: number;
}

export interface TrackingQuota {
  leases: Record<string, TrackingLease>;
  members: Record<string, TrackingMemberWindow>;
  provider: TrackingProviderUsage;
}

export interface QuotaLimits {
  /** 同票冷却：快递100 要求同一单号查询间隔至少半小时。 */
  ticketCooldownMs: number;
  memberWindowMs: number;
  memberWindowCount: number;
  /** 额度文档里最多保留的租约与成员窗口条数：满了拒绝新的，不淘汰仍有效的。 */
  maxLeases: number;
  maxMembers: number;
  /** 额度文档序列化后的字节上限，超出即拒绝出站。 */
  maxQuotaBytes: number;
  /** 供应商日/月总额度；0 表示套餐未确认，只累计计数不设上限。 */
  providerDailyLimit: number;
  providerMonthlyLimit: number;
}

export interface AdmitInput {
  quota: TrackingQuota;
  /** 票标识：同一包裹的两个样品共用一张票，因此共用一条租约。 */
  ticket: string;
  member: string;
  now: number;
  limits?: QuotaLimits;
}

export type AdmitResult =
  | { admitted: true; quota: TrackingQuota }
  | { admitted: false; reason: 'RATE_LIMITED'; retryAfterSeconds: number }
  | { admitted: false; reason: 'PROVIDER_QUOTA' }
  | { admitted: false; reason: 'CAPACITY' };

export interface LimiterModule {
  LIMITS: QuotaLimits;
  readLimits(env: TrackingEnvironment | null | undefined): QuotaLimits;
  readTrackingQuota(raw: unknown): TrackingQuota;
  admitTrackingQuery(input: AdmitInput): AdmitResult;
}

/** 额度文档的一份快照；`revision` 是 CAS 的比对依据。 */
export interface QuotaRecord {
  revision: number;
  quota: unknown;
}

/** 原子额度存储：一次放行 = 读快照 → 判定 → 用 revision CAS 提交。 */
export interface QuotaStore {
  read(): Promise<QuotaRecord> | QuotaRecord;
  commit(revision: number, quota: TrackingQuota): Promise<boolean> | boolean;
}

/** 离线替身：本机回归与打包冒烟用它验证 CAS 语义，生产入口注入集合实现。 */
export interface MemoryQuotaStore extends QuotaStore {
  snapshot(): { revision: number; quota: TrackingQuota };
  write(quota: TrackingQuota): void;
}

export type ReserveReason = 'RATE_LIMITED' | 'PROVIDER_QUOTA' | 'CAPACITY' | 'UNAVAILABLE';

export type ReserveResult =
  | { admitted: true; revision: number }
  | { admitted: false; reason: ReserveReason; retryAfterSeconds?: number };

export interface ReserveInput {
  store: QuotaStore | null | undefined;
  ticket: string;
  member: string;
  now: number;
  limits?: QuotaLimits;
  /** CAS 重试次数；耗尽即按存储不可用处理，不放行。 */
  attempts?: number;
}

export interface QuotaStoreModule {
  createMemoryQuotaStore(initial?: unknown, options?: { revision?: number }): MemoryQuotaStore;
  reserveQuota(input: ReserveInput): Promise<ReserveResult>;
}

export interface Kuaidi100Module {
  PROVIDER: 'kuaidi100';
  ENDPOINT: string;
  sign(param: string, key: string, customer: string): string;
  buildRequest(input: ProviderBuildInput<Kuaidi100Credentials>): OutboundRequest;
  parse(payload: unknown): ProviderParse;
}

export interface KdniaoModule {
  PROVIDER: 'kdniao';
  ENDPOINT: string;
  REQUEST_TYPE: string;
  /** 入参是 URL 编码后的 RequestData，口径待沙箱核对（见文档「未验项」）。 */
  sign(encodedRequestData: string, appKey: string): string;
  buildRequest(input: ProviderBuildInput<KdniaoCredentials>): OutboundRequest;
  parse(payload: unknown): ProviderParse;
}

/** `tracking/index.ts` 的汇总出口形状，集成时由 handler.js 引用。 */
export interface TrackingFacade {
  CODES: ErrorsModule['CODES'];
  MESSAGES: ErrorsModule['MESSAGES'];
  LABELS: StatusModule['LABELS'];
  CARRIERS: CarriersModule['CARRIERS'];
  ENV: ConfigModule['ENV'];
  TrackingError: ErrorsModule['TrackingError'];
  readTrackingConfig: ConfigModule['readTrackingConfig'];
  createTrackingService: QueryModule['createTrackingService'];
  LIMITS: LimiterModule['LIMITS'];
  readLimits: LimiterModule['readLimits'];
  readTrackingQuota: LimiterModule['readTrackingQuota'];
  admitTrackingQuery: LimiterModule['admitTrackingQuery'];
  createMemoryQuotaStore: QuotaStoreModule['createMemoryQuotaStore'];
  reserveQuota: QuotaStoreModule['reserveQuota'];
  resolveCarrier: CarriersModule['resolveCarrier'];
  normalizeEvents: EventsModule['normalizeEvents'];
  maskPhones: RedactModule['maskPhones'];
  maskTracking: RedactModule['maskTracking'];
  maskText: RedactModule['maskText'];
  sanitizeDiagnostics: RedactModule['sanitizeDiagnostics'];
}
