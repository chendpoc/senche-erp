export interface EmptyRows<T> {
  rows: T[];
  total: number;
  hasMore: boolean;
}

export function emptyRows<T>(): EmptyRows<T> {
  return { rows: [], total: 0, hasMore: false };
}

export function pendingRequest(capability: string): Promise<never> {
  const error = Object.assign(new Error(`${capability}待后端接入`), {
    code: 'UI_API_PENDING',
    status: 501,
  });
  return Promise.reject(error);
}

export function toPageErrorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  if (error && typeof error === 'object') {
    const value = error as { message?: unknown; errMsg?: unknown };
    if (typeof value.message === 'string' && value.message.trim()) return value.message;
    if (typeof value.errMsg === 'string' && /(?:request|uploadFile|downloadFile):fail/.test(value.errMsg)) {
      return '网络连接失败，请检查网络后重试';
    }
  }
  return fallback;
}
