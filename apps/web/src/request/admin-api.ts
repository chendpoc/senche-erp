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

export async function readFile(
  path: string,
  params: Record<string, unknown>,
  fallback: string,
  post?: object,
) {
  const headers: Record<string, string> = { Origin: window.location.origin };
  if (post) {
    headers['Content-Type'] = 'application/json';
    headers[httpHeader.idempotencyKey] = crypto.randomUUID();
  }
  const fetchFile = () =>
    fetch('/api/' + path + query(params), {
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      method: post ? 'POST' : 'GET',
      body: post ? JSON.stringify(post) : undefined,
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
      throw new ApiError(
        result.message || '登录状态已失效',
        401,
        result.code,
        response.headers.get('x-request-id') ?? undefined,
      );
    }
    throw new ApiError(
      result.message || '文件下载失败',
      response.status,
      result.code,
      response.headers.get('x-request-id') ?? undefined,
    );
  }
  const disposition = response.headers.get('content-disposition') ?? '';
  const encoded = /filename\*=UTF-8''([^;]+)/.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : fallback;
  const blob = await response.blob();
  return { blob, name };
}

export async function download(
  path: string,
  params: Record<string, unknown>,
  fallback: string,
  previewImage?: (blob: Blob, name: string) => void,
) {
  const { blob, name } = await readFile(path, params, fallback);
  if (previewImage && ['image/jpeg', 'image/png', 'image/webp'].includes(blob.type)) {
    previewImage(blob, name);
    return;
  }
  saveDownload(blob, name);
}
export function saveDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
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

export async function uploadAttachment(file: File, sampleId?: string, mime = file.type) {
  const result = await send<{ object_key: string }>('/attachments', {
    method: 'POST',
    data: file,
    params: { sampleId },
    headers: { 'Content-Type': mime, 'X-File-Name': encodeURIComponent(file.name) },
  });
  return result.object_key;
}
