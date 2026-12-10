import { errorCode, httpHeader } from '@senche/constants';
import { ApiError, notifyUnauthorized, onUnauthorized, request as send } from '../admin/request.ts';

export { ApiError, onUnauthorized };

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
  const params = Object.fromEntries(
    Object.entries(options.params ?? {}).filter(
      ([, value]) => value !== undefined && value !== null && value !== '',
    ),
  );
  return send<T>(path, {
    method,
    data: options.body,
    params,
    skipAuthRefresh: options.retry === false,
    headers: options.idempotencyKey
      ? { [httpHeader.idempotencyKey]: options.idempotencyKey }
      : undefined,
  });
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
      // The shared request layer has already cleared the session.
    }
  }
  if (!response.ok) {
    const result = (await response.json()) as { message?: string; code?: string };
    if (response.status === 401) {
      notifyUnauthorized();
      throw new ApiError(result.message || '登录状态已失效', 401, result.code);
    }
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
