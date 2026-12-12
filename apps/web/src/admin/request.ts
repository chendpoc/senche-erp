import axios, { AxiosHeaders, CanceledError } from 'axios';
import qs from 'qs';
import { httpHeader } from '@senche/constants';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';

export interface RequestOptions extends AxiosRequestConfig {
  skipAuthRefresh?: boolean;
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
let refreshTask: Promise<unknown> | undefined;
const pendingWrites = new Map<string, Promise<unknown>>();
const operationIds = new Map<string, string>();

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  return value;
}

export function onUnauthorized(handler: () => void) {
  unauthorized = handler;
}

export function notifyUnauthorized() {
  unauthorized?.();
}

const service = axios.create({
  baseURL: (typeof window === 'undefined' ? 'http://localhost' : window.location.origin) + '/api',
  adapter: 'fetch',
  timeout: 30000,
  withCredentials: true,
  paramsSerializer: (params) => qs.stringify(params, { arrayFormat: 'comma', skipNulls: true }),
});

service.interceptors.request.use((config) => {
  config.headers.set('Origin', window.location.origin);
  if (config.method?.toLowerCase() !== 'get' && !config.headers.has(httpHeader.idempotencyKey)) {
    config.headers.set(httpHeader.idempotencyKey, crypto.randomUUID());
  }
  return config;
});

service.interceptors.response.use(undefined, async (error: unknown) => {
  if (error instanceof CanceledError) return Promise.reject(error);
  if (axios.isAxiosError(error)) {
    const config = error.config as RequestOptions | undefined;
    if (error.response?.status === 401 && config && !config.skipAuthRefresh) {
      try {
        refreshTask ??= service
          .post('/auth/refresh', {}, { skipAuthRefresh: true } as RequestOptions)
          .finally(() => {
            refreshTask = undefined;
          });
        await refreshTask;
        return service.request({ ...config, skipAuthRefresh: true } as RequestOptions);
      } catch {
        notifyUnauthorized();
      }
    } else if (error.response?.status === 401) {
      notifyUnauthorized();
    }
    const result = error.response?.data as { message?: string; code?: string } | undefined;
    return Promise.reject(
      new ApiError(
        result?.message || error.message || '操作未完成，请重试',
        error.response?.status ?? 0,
        result?.code,
      ),
    );
  }
  return Promise.reject(error);
});

export async function request<T = unknown>(url: string, config: RequestOptions = {}): Promise<T> {
  if ((config.method ?? 'get').toLowerCase() === 'get') return runRequest<T>(url, config);
  const fingerprint = JSON.stringify(
    canonical([url, config.method ?? 'post', config.data ?? {}, config.params ?? {}]),
  );
  const headers =
    config.headers instanceof AxiosHeaders
      ? config.headers
      : new AxiosHeaders(config.headers as ConstructorParameters<typeof AxiosHeaders>[0]);
  config.headers = headers;
  const headerValue = headers.get(httpHeader.idempotencyKey);
  const explicit = headerValue === undefined ? undefined : String(headerValue);
  const operationId = explicit || operationIds.get(fingerprint) || crypto.randomUUID();
  if (!explicit && !operationIds.has(fingerprint)) operationIds.set(fingerprint, operationId);
  headers.set(httpHeader.idempotencyKey, operationId);
  const lockKey = operationId + ':' + fingerprint;
  if (pendingWrites.has(lockKey)) return pendingWrites.get(lockKey) as Promise<T>;
  const task = runRequest<T>(url, config)
    .then((result) => {
      operationIds.delete(fingerprint);
      return result;
    })
    .finally(() => {
      pendingWrites.delete(lockKey);
    });
  pendingWrites.set(lockKey, task);
  return task;
}

async function runRequest<T>(url: string, config: RequestOptions): Promise<T> {
  const response = (await service.request({ url, ...config })) as AxiosResponse<{
    ok: boolean;
    code?: string;
    message?: string;
    data: T;
  }>;
  const result = response.data;
  if (!result?.ok) {
    if (response.status === 401) notifyUnauthorized();
    throw new ApiError(result?.message || '操作未完成，请重试', response.status, result?.code);
  }
  return result.data;
}
