import { errorCode, httpHeader } from '@senche/constants';

export interface Envelope<T> {
  ok: boolean;
  code?: string;
  message?: string;
  data: T;
}
export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
let unauthorized: (() => void) | undefined;
export function onUnauthorized(handler: () => void) {
  unauthorized = handler;
}
export function query(values: Record<string, unknown>) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  const text = params.toString();
  return text ? '?' + text : '';
}
export async function request<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    params?: Record<string, unknown>;
    retry?: boolean;
    idempotencyKey?: string;
  } = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const idempotencyKey =
    method !== 'GET' ? (options.idempotencyKey ?? crypto.randomUUID()) : undefined;
  const response = await fetch('/api/' + path + query(options.params ?? {}), {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      Accept: 'application/json',
      Origin: window.location.origin,
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(idempotencyKey ? { [httpHeader.idempotencyKey]: idempotencyKey } : {}),
    },
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  const result = (await response.json()) as Envelope<T>;
  if (response.status === 401 && options.retry !== false) {
    try {
      await request('auth/refresh', { method: 'POST', body: {}, retry: false });
      return request<T>(path, { ...options, idempotencyKey, retry: false });
    } catch {
      unauthorized?.();
    }
  }
  if (!response.ok || !result.ok) {
    if (response.status === 401) unauthorized?.();
    throw new ApiError(result.message || '操作未完成，请重试', response.status, result.code);
  }
  return result.data;
}
export async function download(path: string, params: Record<string, unknown>, fallback: string) {
  const fetchFile = () =>
    fetch('/api/' + path + query(params), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { Origin: window.location.origin },
    });
  let response = await fetchFile();
  if (response.status === 401) {
    try {
      await request('auth/refresh', { method: 'POST', body: {}, retry: false });
      response = await fetchFile();
    } catch {
      unauthorized?.();
    }
  }
  if (!response.ok) {
    const result = (await response.json()) as Envelope<unknown>;
    if (response.status === 401) unauthorized?.();
    throw new ApiError(result.message || '文件下载失败', response.status, result.code);
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : fallback;
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}
export function fileBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('无法读取所选文件'));
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.readAsDataURL(file);
  });
}
export function isSessionRevoked(error: unknown) {
  return (
    error instanceof ApiError && error.status === 401 && error.code === errorCode.sessionRevoked
  );
}

export async function uploadAttachment(file: File) {
  const grant = await request<{ object_key: string; url: string; headers: Record<string, string> }>(
    'attachments/sign',
    { method: 'POST', body: { mime: file.type, bytes: file.size } },
  );
  const response = await fetch(grant.url, {
    method: 'PUT',
    body: file,
    headers: {
      'Content-Disposition': 'attachment',
      'Content-Type': file.type,
      'x-cos-forbid-overwrite': 'true',
    },
  });
  if (!response.ok) throw new ApiError('附件上传失败', response.status);
  return grant.object_key;
}
