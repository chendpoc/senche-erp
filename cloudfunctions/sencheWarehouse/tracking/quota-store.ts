// 独立额度存储（CDPF-26 接线批次修订）。
//
// 方案评审稿要求「限流记录放在仅服务端可读写的集合，供应商调用在原仓库文档的提交及冲突重试循环之外执行」。
// 第一版把额度塞进仓库文档，复现出两个问题：每次放行都重写整份仓库 payload 并推进 revision，与样品、
// 建档等写入抢同一次 CAS；额度还会挤占仓库文档 384 KiB 的容量。这里改成独立额度文档：
//
//   read()                  → { revision, quota }  只读这一份小文档
//   commit(revision, quota)  → boolean              同一份文档的 revision CAS
//
// 放行 = 读快照 → `limiter.ts` 判定 → CAS 提交；提交失败说明另一个实例抢先，重读重判。
// 存储读写异常、CAS 重试耗尽、条目或字节超限都一律不放行：没有额度保护时宁可拒绝出站，
// 也不让计费接口裸奔（对应方案稿的「限流存储异常时停止出站」）。
import type {
  LimiterModule, MemoryQuotaStore, QuotaRecord, QuotaStoreModule, ReserveInput, ReserveResult, TrackingQuota,
} from './types.ts';

const { LIMITS, readTrackingQuota, admitTrackingQuery } = require('./limiter.ts') as LimiterModule;

const DEFAULT_ATTEMPTS = 3;

const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

// 离线替身：本机回归、打包冒烟与本地联调用它验证与集合实现相同的 CAS 语义；
// 生产入口注入真实集合实现（见 index.js），没注入就按「未开通」处理，不会静默跳过限流。
function createMemoryQuotaStore(initial?: unknown, options?: { revision?: number }): MemoryQuotaStore {
  let record: QuotaRecord = { revision: options?.revision ?? (initial == null ? 0 : 1), quota: initial ?? null };
  return {
    read: async () => structuredClone(record),
    commit: async (at, quota) => {
      if (at !== record.revision) return false;
      record = { revision: at + 1, quota: structuredClone(quota) };
      return true;
    },
    snapshot: () => ({ revision: record.revision, quota: readTrackingQuota(record.quota) }),
    // 本地替身专用：直接写一份状态（等价于另一个写入方先把文档推进一格）
    write: (quota) => { record = { revision: record.revision + 1, quota }; },
  };
}

async function reserveQuota({ store, ticket, member, now, limits = LIMITS, attempts = DEFAULT_ATTEMPTS }: ReserveInput): Promise<ReserveResult> {
  if (!store || typeof store.read !== 'function' || typeof store.commit !== 'function') {
    return { admitted: false, reason: 'UNAVAILABLE' };
  }
  for (let attempt = 0; attempt < Math.max(1, attempts); attempt += 1) {
    let record: QuotaRecord;
    try { record = await store.read(); }
    catch { return { admitted: false, reason: 'UNAVAILABLE' }; }
    // 快照形状不对（读到了别的文档或被改坏）时不猜 revision：宁可拒绝出站
    if (!record || !Number.isSafeInteger(record.revision) || record.revision < 0 ||
        record.revision === Number.MAX_SAFE_INTEGER ||
        (record.revision === 0 ? record.quota !== null : record.quota == null)) {
      return { admitted: false, reason: 'UNAVAILABLE' };
    }
    let quota: TrackingQuota;
    try { quota = readTrackingQuota(record.quota); }
    catch { return { admitted: false, reason: 'UNAVAILABLE' }; }
    const admission = admitTrackingQuery({ quota, ticket, member, now, limits });
    if (!admission.admitted) return admission;
    // 字节上限在提交前判定：超了就失败关闭，不写坏文档，也不出站
    if (byteLength(admission.quota) > limits.maxQuotaBytes) return { admitted: false, reason: 'CAPACITY' };
    let committed: boolean;
    try { committed = await store.commit(record.revision, admission.quota); }
    catch { return { admitted: false, reason: 'UNAVAILABLE' }; }
    if (committed) return { admitted: true, revision: record.revision + 1 };
  }
  // CAS 一直被抢先：不重试出站，按存储不可用处理，下一次点击再走一遍判定
  return { admitted: false, reason: 'UNAVAILABLE' };
}

const api: QuotaStoreModule = { createMemoryQuotaStore, reserveQuota };

module.exports = api;
