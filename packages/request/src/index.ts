import type { ApiResponse } from '@senche/types';

export interface RequestConfig {
  action: string;
  args: unknown[];
  revision?: number;
}

type Failure = Extract<ApiResponse<never>, { ok: false }>;

// Each transport owns its session policy and the diagnostic fields attached to errors.
export function parseApiResponse<T>(
  envelope: ApiResponse<T>,
  onFailure: (result: Failure) => T | Promise<T>,
): T | Promise<T> {
  return envelope.ok ? envelope.data : onFailure(envelope);
}

export async function withPagedList<T>(
  read: (page: number) => Promise<{ rows: T[]; hasMore: boolean }>,
  current?: () => boolean,
): Promise<T[]> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const result = await read(page);
    if (current && !current()) return [];
    rows.push(...result.rows);
    if (!result.hasMore) return rows;
  }
}
