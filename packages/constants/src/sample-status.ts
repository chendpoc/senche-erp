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
