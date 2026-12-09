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
