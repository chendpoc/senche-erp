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
