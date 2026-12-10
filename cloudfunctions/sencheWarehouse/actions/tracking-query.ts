import { phoneAdmission } from '../membership.js';
import { sampleOpen, type WarehouseAccess } from './sample-access.ts';
import type { OutboundTransport, QuotaStore, ReportDiagnostics, TrackingCode, TrackingConfig, TrackingEnvironment, TrackingFacade } from '../tracking/types.ts';
import { flatText } from './create-signature.ts';
import { isSampleId } from './create-receipts.ts';

type ResultError = { ok: false; code: string; message: string };
type Target = { error: ResultError } | { error?: undefined; userId: string; ticket: string; carrier: string; trackingNo: string };
type WarehouseRead = () => Promise<{ payload?: string } | null>;
type TrackingOptions = {
  tracking: TrackingFacade | null;
  http: OutboundTransport | null;
  quotaStore: QuotaStore | null;
  env: TrackingEnvironment;
  report: ReportDiagnostics;
};

export function createTrackingAction({ tracking, http, quotaStore, env, report }: TrackingOptions) {
  // 物流查询的接线点：适配层、出站传输与配置从外部注入。缺任一项按「服务未开通」处理，
  // 不猜默认值也不出站；凭据只从云函数进程环境变量读，客户端拿不到。
  function trackingTarget(data: WarehouseAccess, identity: string, sampleId: string): Target {
    const userId = data.members[identity];
    const member = data.state.users.find((entry) => entry.id === userId)!;
    const denied = phoneAdmission(data, identity, member);
    if (denied) return { error: denied as ResultError };
    // 与详情页同一可见规则：归档件只有管理员还能打开，不存在与无权同一文案
    const sample = sampleOpen(data, sampleId, member);
    if (!sample) return { error: { ok: false, code: 'REJECTED', message: '样品已归档或不存在' } };
    // 寄样物流沿用详情页「寄样物流」标签的判定：只有管理员与寄样人自己看得到运单
    const visible = member.role === 'admin' || (!sample.handoverPending && sample.ownerId === member.id && sample.submitterId === member.id);
    if (!visible) return { error: { ok: false, code: 'REJECTED', message: '仅寄样人或管理员可查询该票物流' } };
    const carrier = flatText(sample.carrier);
    const trackingNo = flatText(sample.trackingNo).replace(/\s/g, '').toUpperCase();
    if (!trackingNo) {
      return { error: { ok: false, code: 'NO_TRACKING', message: tracking ? tracking.MESSAGES.NO_TRACKING : '未填写运单号' } };
    }
    // 同一包裹的两个样品共用一张票，所以租约按包裹而不是按样品
    return { carrier, trackingNo, ticket: flatText(sample.parcelId) || carrier + '|' + trackingNo, userId };
  }
  const trackingConfig = () => (tracking && typeof tracking.readTrackingConfig === 'function'
    ? tracking.readTrackingConfig(env) : null);
  const trackingReport: ReportDiagnostics = (stage, fields) => {
    try { report(stage, fields); } catch { /* 诊断写入失败不影响查询结果 */ }
  };
  // 客户端只看到白名单业务码与固定文案：供应商原始报文、原始原因不进回包。
  async function runTrackingQuery(tracking: TrackingFacade, http: OutboundTransport, config: TrackingConfig, carrier: string, trackingNo: string) {
    try {
      const query = tracking.createTrackingService({ config, http, report: trackingReport });
      const result = await query({ carrier, trackingNo });
      return { ok: true, data: { ...result, statusLabel: tracking.LABELS[result.status] || tracking.LABELS.unknown } };
    } catch (caught) {
      const error = caught as { code?: TrackingCode; requestId?: string } | null;
      const code = (error?.code && tracking.CODES[error.code]) || 'UPSTREAM_ERROR';
      return { ok: false, code, message: tracking.MESSAGES[code], requestId: (error && error.requestId) || '' };
    }
  }
  return async (id: unknown, data: WarehouseAccess, identity: string, read: WarehouseRead) => {
    const sampleId = flatText(id);
    if (!isSampleId(sampleId)) return { ok: false, code: 'ACTION', message: '样品编号无效' };
    const resolved = trackingTarget(data, identity, sampleId);
    if (resolved.error) return resolved.error;
    const { carrier, trackingNo, ticket } = resolved;
    const config = trackingConfig();
    if (!tracking || !http || !config) {
      return { ok: false, code: 'PROVIDER_NOT_CONFIGURED', message: tracking ? tracking.MESSAGES.PROVIDER_NOT_CONFIGURED : '物流服务尚未开通' };
    }
    // 承运商与核验字段也必须在占额度之前判定：适配层同样会拒，但那已经消耗一次租约，
    // 用户补齐信息后会被自己的租约挡半小时。映射复用适配层的表，不另立一张。
    const match = tracking.resolveCarrier(config.provider, carrier);
    if (!match) return { ok: false, code: 'UNSUPPORTED_CARRIER', message: tracking.MESSAGES.UNSUPPORTED_CARRIER };
    // 页面还没有采集面单核验字段的授权与入口，先明确拒绝，不出站也不白花一次计费调用
    if (match.verification) {
      return { ok: false, code: 'VERIFICATION_REQUIRED', message: tracking.MESSAGES.VERIFICATION_REQUIRED };
    }
    // 额度落在独立的额度文档里，用该文档自己的 revision CAS 提交：一次放行只写这一份小文档，
    // 不与仓库写入抢 CAS，也不占仓库文档 384 KiB 的容量。没有注入额度存储即按「未开通」处理。
    if (!quotaStore) {
      return { ok: false, code: 'PROVIDER_NOT_CONFIGURED', message: tracking.MESSAGES.PROVIDER_NOT_CONFIGURED };
    }
    const reservation = await tracking.reserveQuota({
      store: quotaStore, ticket, member: resolved.userId, now: Date.now(), limits: tracking.readLimits(env),
    });
    if (!reservation.admitted) {
      trackingReport('tracking_query', tracking.sanitizeDiagnostics({ outcome: reservation.reason, carrier, trackingNo }));
      if (reservation.reason === 'RATE_LIMITED') {
        return {
          ok: false, code: 'RATE_LIMITED', message: tracking.MESSAGES.RATE_LIMITED,
          retryAfterSeconds: reservation.retryAfterSeconds,
        };
      }
      if (reservation.reason === 'PROVIDER_QUOTA') {
        return { ok: false, code: 'PROVIDER_QUOTA', message: tracking.MESSAGES.PROVIDER_QUOTA };
      }
      if (reservation.reason === 'CAPACITY') {
        return { ok: false, code: 'CAPACITY', message: '物流查询额度已达容量上限，请联系管理员' };
      }
      return { ok: false, code: 'LIMITER_UNAVAILABLE', message: tracking.MESSAGES.LIMITER_UNAVAILABLE };
    }
    const reply = await runTrackingQuery(tracking, http, config, carrier, trackingNo);
    // 出站期间成员可能被停用、包裹被交接或换票：回包前按最新文档复核，失效结果一律丢弃。
    // 额度已经在放行时用掉（可能已计费），不因丢弃结果而归还，否则重试即可免费打供应商。
    let fresh;
    try { fresh = await read(); }
    catch { return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' }; }
    if (!fresh || !fresh.payload) {
      return { ok: false, code: 'MEMBERSHIP', message: '当前微信未加入仓库或已停用，请联系管理员' };
    }
    let rechecked;
    try { rechecked = trackingTarget(JSON.parse(fresh.payload), identity, sampleId); }
    catch { return { ok: false, code: 'UNAVAILABLE', message: '云仓库暂时不可用，请稍后重试' }; }
    const changed = !rechecked.error &&
      (rechecked.carrier !== carrier || rechecked.trackingNo !== trackingNo || rechecked.ticket !== ticket);
    if (rechecked.error || changed) {
      trackingReport('tracking_query', tracking.sanitizeDiagnostics({ outcome: 'STALE', carrier, trackingNo }));
      return rechecked.error || { ok: false, code: 'REJECTED', message: '运单或权限已变更，请重新查询' };
    }
    return reply;
  };
}
