export const actionName = {
  inboundBatches: 'inbound.batches',
  inboundClaim: 'inbound.claim',
  inboundConfirm: 'inbound.confirm',
  inboundReceipts: 'inbound.receipts',
  inboundUnclaimed: 'inbound.unclaimed',
} as const;

export type ActionName = typeof actionName[keyof typeof actionName];
