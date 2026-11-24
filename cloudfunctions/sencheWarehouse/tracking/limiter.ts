// 跨实例额度与同票租约（CDPF-26 接线批次）。
//
// 本模块只做判定，状态由 `quota-store.ts` 落在独立的额度文档里：调用方读快照、这里算出下一份状态、
// 再用该文档的 revision CAS 提交。额度文档与仓库文档分开，所以每次放行只写这一份小文档，
// 既不与样品/建档写入抢 CAS，也不占仓库文档 384 KiB 的容量。见 docs/logistics-tracking-adapter.md。
//
// 数值是首期设计限额，不是云端容量实测。快递100 的公开要求是同一单号查询间隔至少半小时、
// 24 小时不超过 48 次；同票冷却按前者，成员窗口兜住单账号调用量，供应商日/月总额度按套餐确认后
// 用环境变量打开。见 docs/logistics-tracking-adapter.md。
import type {
  AdmitInput, AdmitResult, LimiterModule, QuotaLimits, TrackingProviderUsage, TrackingQuota, TrackingEnvironment,
} from './types.ts';

const LIMITS: QuotaLimits = {
  ticketCooldownMs: 30 * 60 * 1000,
  memberWindowMs: 10 * 60 * 1000,
  memberWindowCount: 10,
  // 额度已移出仓库文档，条目上限只兜住额度文档自身的体积，因此比上一版宽松得多；
  // 满了拒绝新的，不再淘汰仍有效的记录（淘汰会让同票冷却和成员窗口一起失效）。
  maxLeases: 2000,
  maxMembers: 5000,
  maxQuotaBytes: 256 * 1024,
  // 供应商套餐尚未确定：默认只累计计数。日/月上限由环境变量按套餐打开，0 表示不设限。
  providerDailyLimit: 0,
  providerMonthlyLimit: 0,
};

const LIMIT_ENV = {
  providerDailyLimit: 'SENCHE_TRACKING_PROVIDER_DAILY_LIMIT',
  providerMonthlyLimit: 'SENCHE_TRACKING_PROVIDER_MONTHLY_LIMIT',
};

const EMPTY_USAGE: TrackingProviderUsage = { day: '', dayCount: 0, month: '', monthCount: 0 };

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const record = (value: unknown): Record<string, unknown> | null => {
  if (value === null || typeof value !== 'object') return null;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null ? value as Record<string, unknown> : null;
};
const isDay = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const readPositive = (env: TrackingEnvironment | null | undefined, name: string) => {
  const value = Number(String((env && env[name]) || '').trim());
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
};

// 供应商总额度按套餐配置：未配置时只计数不设限，配置后与租约、成员窗口在同一次 CAS 里原子递增。
function readLimits(env: TrackingEnvironment | null | undefined): QuotaLimits {
  return {
    ...LIMITS,
    providerDailyLimit: readPositive(env, LIMIT_ENV.providerDailyLimit),
    providerMonthlyLimit: readPositive(env, LIMIT_ENV.providerMonthlyLimit),
  };
}

const corrupt = (field: string) =>
  Object.assign(new Error(`tracking quota record is malformed: ${field}`), { code: 'INVALID_QUOTA' });

function readTrackingQuota(raw: unknown): TrackingQuota {
  if (raw === undefined || raw === null) return { leases: {}, members: {}, provider: { ...EMPTY_USAGE } };
  const source = record(raw);
  if (!source) throw corrupt('quota');
  const leaseEntries = record(source.leases);
  const memberEntries = record(source.members);
  const usage = record(source.provider);
  if (!leaseEntries) throw corrupt('leases');
  if (!memberEntries) throw corrupt('members');
  if (!usage) throw corrupt('provider');
  const leases = Object.fromEntries(Object.entries(leaseEntries).map(([key, value]) => {
    const entry = record(value);
    if (key in Object.prototype || !entry || !isTime(entry.until)) throw corrupt('leases');
    return [key, { until: entry.until }];
  }));
  const members = Object.fromEntries(Object.entries(memberEntries).map(([key, value]) => {
    const entry = record(value);
    if (key in Object.prototype || !entry || !isTime(entry.from) || !isCount(entry.count) || entry.count === 0) throw corrupt('members');
    return [key, { from: entry.from, count: entry.count }];
  }));
  const { day, month, dayCount, monthCount } = usage;
  if (day === '' && month === '' && dayCount === 0 && monthCount === 0) {
    return { leases, members, provider: { ...EMPTY_USAGE } };
  }
  if (!isDay(day) || month !== day.slice(0, 7) || !isCount(dayCount) || !isCount(monthCount) ||
      dayCount === 0 || dayCount > monthCount || monthCount === Number.MAX_SAFE_INTEGER) throw corrupt('provider');
  return { leases, members, provider: { day, month, dayCount, monthCount } };
}

const retryAfter = (until: number, now: number) => Math.max(1, Math.ceil((until - now) / 1000));
const utcDay = (now: number) => new Date(now).toISOString().slice(0, 10);

// 只在放行时写入租约、计数与供应商用量：被拒绝的调用不产生任何出站，也不改写已有状态。
function admitTrackingQuery({ quota, ticket, member, now, limits = LIMITS }: AdmitInput): AdmitResult {
  // 只清掉确实过期的条目；仍有效的租约与成员窗口一律保留，容量不够时由下面的判定拒绝新的请求。
  const leases: TrackingQuota['leases'] = {};
  const members: TrackingQuota['members'] = {};
  for (const [key, lease] of Object.entries(quota.leases)) if (lease.until > now) leases[key] = lease;
  for (const [key, window] of Object.entries(quota.members)) {
    if (now - window.from < limits.memberWindowMs) members[key] = window;
  }

  const held = leases[ticket];
  if (held) return { admitted: false, reason: 'RATE_LIMITED', retryAfterSeconds: retryAfter(held.until, now) };
  const window = members[member];
  if (window && window.count >= limits.memberWindowCount) {
    return {
      admitted: false, reason: 'RATE_LIMITED',
      retryAfterSeconds: retryAfter(window.from + limits.memberWindowMs, now),
    };
  }

  const day = utcDay(now);
  const month = day.slice(0, 7);
  const usage = quota.provider || EMPTY_USAGE;
  const dayCount = usage.day === day ? usage.dayCount : 0;
  const monthCount = usage.month === month ? usage.monthCount : 0;
  // 供应商总额度：套餐未配置（0）时只计数；配置后到顶即拒绝出站，页面拿到的是额度用尽而不是「没有结果」。
  if (limits.providerDailyLimit > 0 && dayCount >= limits.providerDailyLimit) {
    return { admitted: false, reason: 'PROVIDER_QUOTA' };
  }
  if (limits.providerMonthlyLimit > 0 && monthCount >= limits.providerMonthlyLimit) {
    return { admitted: false, reason: 'PROVIDER_QUOTA' };
  }

  // 容量不足时失败关闭：淘汰仍有效的记录等于把同票冷却与成员限额一起绕过（见复审复现），
  // 因此这里拒绝新的请求，让已有租约与窗口按原样生效到期。
  if (!window && Object.keys(members).length >= limits.maxMembers) return { admitted: false, reason: 'CAPACITY' };
  if (Object.keys(leases).length >= limits.maxLeases) return { admitted: false, reason: 'CAPACITY' };

  leases[ticket] = { until: now + limits.ticketCooldownMs };
  members[member] = window ? { from: window.from, count: window.count + 1 } : { from: now, count: 1 };
  return {
    admitted: true,
    quota: { leases, members, provider: { day, dayCount: dayCount + 1, month, monthCount: monthCount + 1 } },
  };
}

const api: LimiterModule = { LIMITS, readLimits, readTrackingQuota, admitTrackingQuery };

module.exports = api;
