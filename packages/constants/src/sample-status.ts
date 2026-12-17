export const deliveryMode = {
  courier: 'courier',
  onsite: 'onsite',
} as const;

export type DeliveryMode = typeof deliveryMode[keyof typeof deliveryMode];

export const sampleStatus = {
  onsite: 'onsite',
  pending: 'pending',
  transit: 'transit',
  stored: 'stored',
} as const;

export const sampleStatusLabels = {
  onsite: '现场提报 · 未入库',
  pending: '待寄出',
  transit: '运输中',
  stored: '核收结算',
} as const;

export const onsitePhase = {
  awaitingReceipt: 'awaitingReceipt',
  awaitingStock: 'awaitingStock',
  needsReview: 'needsReview',
  stocked: 'stocked',
} as const;

export type OnsitePhase = typeof onsitePhase[keyof typeof onsitePhase];

export const onsitePhaseLabels = {
  [onsitePhase.awaitingReceipt]: '待管理员收样',
  [onsitePhase.awaitingStock]: '已收样，未入库',
  [onsitePhase.needsReview]: '待核对',
  [onsitePhase.stocked]: '现场已入库',
} as const;

export type SampleStatus = keyof typeof sampleStatus;

export const sampleReviewLabels = {
  draft: '草稿',
  pending: '待审核',
  approved: '审核通过',
} as const;

export const preparationLabels = {
  unselected: '待初筛',
  preparing: '初筛通过 · 准备中',
  ready: '待上会',
  reselect: '待重新初筛',
  eliminated: '选品淘汰',
} as const;

export function preparationLabel(status: keyof typeof preparationLabels, canReady = false) {
  return status === 'preparing' && canReady ? '待确认上会' : preparationLabels[status] ?? '';
}

export const meetingDecisionLabels = {
  keep_sample: '留样',
  selected: '定品',
  eliminated: '产品会淘汰',
} as const;

export function receiptLabel(state: string, outcome?: string | null) {
  if (state === 'confirmed') return '已入库';
  if (state === 'quarantined') return '异常隔离';
  if (outcome === 'closed') return '已关单';
  if (state === 'voided') return '已作废';
  if (state !== 'pending' && state !== 'late') return '—';
  const label = outcome === 'passed' ? '待入库' : outcome === 'failed' ? '质检不合格'
    : outcome === '' ? '待质检' : '已收样';
  return state === 'late' ? label + ' · 补到' : label;
}

// The receipt UUID is the permanent label identity, including before inspection.
export const receiptQr = (id: string) => 'senche://receipt/' + id;
