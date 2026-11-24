// 跨实例额度与同票租约（CDPF-26 接线批次）。
//
// 状态不落在本模块里：调用方把它随仓库文档一起 CAS 提交，所以同票并发时只有一个实例能先提交成功，
// 输的一方重读后命中租约、零出站。这样不需要额外集合或分布式锁，也不需要新的云端资源。
//
// 数值是首期设计限额，不是云端容量实测。快递100 的公开要求是同一单号查询间隔至少半小时、
// 24 小时不超过 48 次；同票冷却按前者，成员窗口与条目上限兜住调用量和文档体积，
// 供应商套餐确认后再调。见 docs/logistics-tracking-adapter.md。
import type { AdmitInput, AdmitResult, LimiterModule, QuotaLimits, TrackingQuota } from './types.ts';

const LIMITS: QuotaLimits = {
  ticketCooldownMs: 30 * 60 * 1000,
  memberWindowMs: 10 * 60 * 1000,
  memberWindowCount: 10,
  maxLeases: 60,
  maxMembers: 200,
};

const isTime = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

// 文档里的记录可能来自更早的版本或被改坏：形状不对的条目按不存在处理，
// 只保留可以判定的部分，宁可多放行一次也不把坏值当成有效租约。
function readTrackingQuota(raw: unknown): TrackingQuota {
  const source = record(raw);
  const leases: TrackingQuota['leases'] = {};
  const members: TrackingQuota['members'] = {};
  for (const [key, value] of Object.entries(record(source && source.leases) || {})) {
    const entry = record(value);
    if (entry && isTime(entry.until)) leases[key] = { until: entry.until };
  }
  for (const [key, value] of Object.entries(record(source && source.members) || {})) {
    const entry = record(value);
    if (entry && isTime(entry.from) && isCount(entry.count)) {
      members[key] = { from: entry.from, count: entry.count };
    }
  }
  return { leases, members };
}

const retryAfter = (until: number, now: number) => Math.max(1, Math.ceil((until - now) / 1000));

// 超出上限时丢掉最接近到期的那部分：它们本来就是最快恢复可查的，
// 保留它们只会占掉文档体积而不增加保护。
function keepSoonest<T extends { until: number } | { from: number }>(entries: Record<string, T>, limit: number, time: (entry: T) => number) {
  const keys = Object.keys(entries);
  if (keys.length <= limit) return entries;
  const kept: Record<string, T> = {};
  for (const key of keys.sort((a, b) => time(entries[b]) - time(entries[a])).slice(0, limit)) kept[key] = entries[key];
  return kept;
}

// 只在放行时写入租约与计数：被拒绝的调用不改文档，也不产生任何出站。
function admitTrackingQuery({ quota, ticket, member, now }: AdmitInput): AdmitResult {
  const leases: TrackingQuota['leases'] = {};
  const members: TrackingQuota['members'] = {};
  for (const [key, lease] of Object.entries(quota.leases)) if (lease.until > now) leases[key] = lease;
  for (const [key, window] of Object.entries(quota.members)) {
    if (now - window.from < LIMITS.memberWindowMs) members[key] = window;
  }

  const held = leases[ticket];
  if (held) return { admitted: false, retryAfterSeconds: retryAfter(held.until, now) };
  const window = members[member];
  if (window && window.count >= LIMITS.memberWindowCount) {
    return { admitted: false, retryAfterSeconds: retryAfter(window.from + LIMITS.memberWindowMs, now) };
  }

  leases[ticket] = { until: now + LIMITS.ticketCooldownMs };
  members[member] = window ? { from: window.from, count: window.count + 1 } : { from: now, count: 1 };
  return {
    admitted: true,
    quota: {
      leases: keepSoonest(leases, LIMITS.maxLeases, (lease) => lease.until),
      members: keepSoonest(members, LIMITS.maxMembers, (window_) => window_.from),
    },
  };
}

const api: LimiterModule = { LIMITS, readTrackingQuota, admitTrackingQuery };

module.exports = api;
