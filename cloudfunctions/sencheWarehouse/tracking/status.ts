import type { ProviderName, StatusModule, TrackingStatus } from './types.ts';

// 供应商状态码 → 归一化状态。编码表来自两家候选供应商的公开文档，需在联调时用真实运单核对。
// 归一化状态与仓储进度是两条独立的展示口径，不写入 samples.status。
const LABELS: Record<TrackingStatus, string> = {
  picked_up: '已揽收',
  in_transit: '运输中',
  out_for_delivery: '派送中',
  delivered: '已签收',
  exception: '运输异常',
  returned: '已退回',
  unknown: '状态待确认',
};

const KUAIDI100: Record<string, TrackingStatus> = {
  0: 'in_transit',
  1: 'picked_up',
  2: 'exception',
  3: 'delivered',
  4: 'returned',
  5: 'out_for_delivery',
  6: 'returned',
  7: 'in_transit',
  8: 'in_transit',
  9: 'exception',
  10: 'in_transit',
  11: 'in_transit',
  12: 'in_transit',
  13: 'exception',
  14: 'exception',
};

// 快递鸟 8002 的 State=0 表示供应商明确无轨迹，由适配器转成 NO_TRACE，不进入本表。
const KDNIAO: Record<string, TrackingStatus> = {
  1: 'picked_up',
  2: 'in_transit',
  3: 'delivered',
  4: 'exception',
  5: 'in_transit',
  6: 'in_transit',
  7: 'returned',
};

const TABLES: Partial<Record<ProviderName, Record<string, TrackingStatus>>> = { kuaidi100: KUAIDI100, kdniao: KDNIAO };

function toStatus(provider: ProviderName, state: unknown): TrackingStatus {
  const table = TABLES[provider] || {};
  return table[String(state)] || 'unknown';
}

function isNoTraceState(provider: ProviderName, state: unknown): boolean {
  return provider === 'kdniao' && String(state) === '0';
}

const api: StatusModule = { LABELS, toStatus, isNoTraceState };

module.exports = api;
