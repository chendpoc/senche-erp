import type { ApiResponse } from '@senche/types';
export interface RequestConfig {
    action: string;
    args: unknown[];
    revision?: number;
}
type Failure = Extract<ApiResponse<never>, {
    ok: false;
}>;
export declare function parseApiResponse<T>(envelope: ApiResponse<T>, onFailure: (result: Failure) => T | Promise<T>): T | Promise<T>;
export declare function withPagedList<T>(read: (page: number) => Promise<{
    rows: T[];
    hasMore: boolean;
}>, current?: () => boolean): Promise<T[]>;
export {};
