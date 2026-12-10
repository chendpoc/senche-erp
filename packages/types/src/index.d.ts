export interface PageQuery {
  page?: number;
  pageSize?: number;
}

export interface PageResult<T> {
  rows: T[];
  hasMore: boolean;
}

export type ApiResponse<T> =
  | { ok: true; data: T }
  | { ok: false; code?: string; message?: string };

export interface ChoiceDto {
  id: string;
  name: string;
}
export interface MemberDto extends ChoiceDto {
  role: string;
  active: boolean;
  sampleExport?: boolean;
}
export interface SampleDto extends ChoiceDto {
  canEdit: boolean;
  deleted?: boolean;
  code: string;
  category: string[];
  categoryId: string;
  brand: string;
  supplier: string;
  spec: string;
  quantity: number;
  carrier: string;
  trackingNo: string;
  description: string;
  status: string;
  statusLabel: string;
  ownerName: string;
}
