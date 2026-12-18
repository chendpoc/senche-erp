import axios, { AxiosHeaders, CanceledError } from 'axios';
import qs from 'qs';
import { httpHeader } from '@senche/constants';
import type { AxiosRequestConfig, AxiosResponse } from 'axios';

export interface RequestOptions extends AxiosRequestConfig {
  skipAuthRefresh?: boolean;
  sessionGeneration?: number;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly traceId?: string;

  constructor(message: string, status: number, code?: string, traceId?: string) {
    super(status >= 500 && traceId ? message + '（排查编号 ' + traceId + '）' : message);
    this.traceId = traceId;
    this.status = status;
    this.code = code;
  }
}

let unauthorized: (() => void) | undefined;
let refreshTask: Promise<unknown> | undefined;
const pendingWrites = new Map<string, Promise<unknown>>();
const operationIds = new Map<string, { id: string; expiresAt: number }>();
let sessionGeneration = 0;
const maxRetryKeys = 100;
const retryKeyTtl = 30 * 60_000;

export function clearRequestSession() {
  sessionGeneration += 1;
  pendingWrites.clear();
  operationIds.clear();
  refreshTask = undefined;
}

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
  const generation = (config as RequestOptions).sessionGeneration;
  if (generation !== undefined && generation !== sessionGeneration) throw new CanceledError();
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
    if (config?.sessionGeneration !== undefined && config.sessionGeneration !== sessionGeneration)
      return Promise.reject(new CanceledError());
    if (error.response?.status === 401 && config && !config.skipAuthRefresh) {
      try {
        if (!refreshTask) {
          const generation = sessionGeneration;
          refreshTask = service
            .post('/auth/refresh', {}, {
              skipAuthRefresh: true,
              sessionGeneration: generation,
            } as RequestOptions)
            .finally(() => {
              if (generation === sessionGeneration) refreshTask = undefined;
            });
        }
        await refreshTask;
        if (config.sessionGeneration !== sessionGeneration) throw new CanceledError();
        return service.request({ ...config, skipAuthRefresh: true } as RequestOptions);
      } catch {
        if (config.sessionGeneration === sessionGeneration) notifyUnauthorized();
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
        error.response?.headers?.['x-request-id'],
      ),
    );
  }
  return Promise.reject(error);
});

export async function request<T = unknown>(url: string, config: RequestOptions = {}): Promise<T> {
  const generation = config.sessionGeneration ?? sessionGeneration;
  config = { ...config, sessionGeneration: generation };
  const method = (config.method ?? 'get').toLowerCase();
  if (method === 'get' || /^\/?auth(?:\/|$)/.test(url)) return runRequest<T>(url, config);

  const digest = async (bytes: BufferSource) =>
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  const body =
    config.data instanceof Blob
      ? [
          config.data instanceof File ? config.data.name : undefined,
          config.data.type,
          await digest(await config.data.arrayBuffer()),
        ]
      : (config.data ?? {});
  const fingerprint = await digest(
    new TextEncoder().encode(JSON.stringify(canonical([url, method, body, config.params ?? {}]))),
  );
  if (generation !== sessionGeneration) throw new CanceledError();

  const headers = new AxiosHeaders(config.headers as ConstructorParameters<typeof AxiosHeaders>[0]);
  const headerValue = headers.get(httpHeader.idempotencyKey);
  const explicit = typeof headerValue === 'string' && headerValue !== '';
  if (config.signal?.aborted) {
    if (!explicit) operationIds.delete(fingerprint);
    throw new CanceledError();
  }
  const prior = operationIds.get(fingerprint);
  const operationId = explicit
    ? headerValue
    : prior && prior.expiresAt > Date.now()
      ? prior.id
      : crypto.randomUUID();
  headers.set(httpHeader.idempotencyKey, operationId);
  const lockKey = generation + ':' + (explicit ? headerValue : '') + ':' + fingerprint;
  const pending = pendingWrites.get(lockKey);
  if (pending) return pending as Promise<T>;
  if (!explicit) operationIds.delete(fingerprint);

  const task = runRequest<T>(url, { ...config, headers })
    .catch((error) => {
      if (
        !explicit &&
        generation === sessionGeneration &&
        !config.signal?.aborted &&
        error instanceof ApiError &&
        (error.status === 0 || error.status >= 500)
      ) {
        const now = Date.now();
        for (const [key, value] of operationIds)
          if (value.expiresAt <= now) operationIds.delete(key);
        if (operationIds.size >= maxRetryKeys) {
          const oldest = operationIds.keys().next();
          if (!oldest.done) operationIds.delete(oldest.value);
        }
        operationIds.set(fingerprint, { id: operationId, expiresAt: now + retryKeyTtl });
      }
      throw error;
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
  if (config.sessionGeneration !== sessionGeneration) throw new CanceledError();
  const result = response.data;
  if (!result?.ok) {
    if (response.status === 401) notifyUnauthorized();
    throw new ApiError(
      result?.message || '操作未完成，请重试',
      response.status,
      result?.code,
      response.headers?.['x-request-id'],
    );
  }
  return result.data;
}
