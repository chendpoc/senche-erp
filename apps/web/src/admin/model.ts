export interface Sample {
  id: string;
  name: string;
  code: string;
  productCode?: string;
  status: string;
  categoryId?: string;
  supplierId?: string;
  supplier?: string;
  deliveryMode: 'courier' | 'onsite';
  archivedAt?: string;
  version: number;
  shelfId?: string;
  tags: string[];
  verified: boolean;
  verifiedBy?: string;
  verifiedAt?: string;
  ownerId?: string;
  submitterId?: string;
  carrier?: string;
  trackingNumber?: string;
  material: {
    quantity?: number;
    referencePrice?: number;
    productImages?: string[];
    parameters?: string;
    factoryEndorsement?: string;
    qualifications?: string[];
    capacity?: string;
    notes?: string;
  };
}
export interface Option {
  id: string;
  name: string;
  code?: string;
  parentId?: string;
  codePrefix?: string;
  isFood?: boolean;
  enabled?: boolean;
  version?: number;
  [key: string]: unknown;
}
export interface Page<T> {
  rows: T[];
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
}
export interface Receipt {
  id: string;
  receiptBatchId?: string;
  sampleId?: string;
  state: 'pending' | 'late' | 'quarantined' | 'confirmed' | 'voided';
  version: number;
  quantity: number;
  tracking_number?: string;
}
export const statusLabel: Record<string, string> = {
  pending: '待收样',
  transit: '运输中',
  stored: '已入库',
  sealed: '已封存',
  onsite: '现场提报',
};
export const statusColor: Record<string, string> = {
  pending: 'gold',
  transit: 'geekblue',
  stored: 'green',
  sealed: 'default',
  onsite: 'orange',
};
