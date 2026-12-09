import { errorCode } from '@senche/constants/error-codes';
import type { RequestConfig } from '@senche/request';

interface CloudConfig {
  functionName: string;
  envId: string;
  sourceSha?: string;
}
interface Failure {
  ok: false;
  status?: number;
  message?: string;
  code?: string;
  retryAfterSeconds?: number;
}
interface CloudResponse<T> {
  result?: { ok: true; data: T } | Failure;
  requestID?: string;
  requestId?: string;
}

interface Diagnostic {
  kind: string;
}
interface CloudOptions {
  config: CloudConfig;
  initialize(): { state: string; message: string };
  session(): { access_token: string } | null | undefined;
  describeFailure(action: string, error: unknown, origin: string): Diagnostic;
  retainFirstCloudFailure(diagnostic: Diagnostic): void;
}

declare const wx: {
  cloud: {
    callFunction<T>(request: {
      name: string;
      config: { env: string };
      data: RequestConfig & { access_token?: string; sourceSha?: string };
    }): Promise<CloudResponse<T>>;
  };
};

export function createCloudRequest({
  config, initialize, session, describeFailure, retainFirstCloudFailure,
}: CloudOptions, parse: typeof import('@senche/request').parseApiResponse):
    <T>(action: string, args: unknown[], beforeSend?: () => void) => Promise<T> {
  return async function invoke<T>(action: string, args: unknown[], beforeSend?: () => void) {
    const status = initialize();
    if (status.state !== 'initialized') throw new Error(status.message);
    let response: CloudResponse<T>;
    beforeSend?.();
    try {
      const data: RequestConfig & { access_token?: string; sourceSha?: string } = { action, args };
      const current = session();
      if (current && !action.startsWith('auth.')) data.access_token = current.access_token;
      if (config.sourceSha) data.sourceSha = config.sourceSha;
      response = await wx.cloud.callFunction<T>({ name: config.functionName, config: { env: config.envId }, data });
    } catch (error) {
      const diagnostic = describeFailure(action, error, 'sdk');
      retainFirstCloudFailure(diagnostic);
      const message = diagnostic.kind === 'function-not-found'
        ? '仓库云函数尚未部署，请联系管理员' : '无法连接云仓库，请检查网络后重试';
      throw Object.assign(new Error(message), { diagnostic });
    }
    const result = response?.result;
    function reject(result?: Failure): never {
      const rejected = result?.ok === false;
      const diagnostic = describeFailure(action, {
        code: result && result.code, requestId: response?.requestID || response?.requestId,
      }, rejected ? 'business' : 'protocol');
      if (!rejected || [errorCode.target, errorCode.signing, errorCode.setup, errorCode.unavailable].includes(result?.code ?? '')) {
        retainFirstCloudFailure(diagnostic);
      }
      throw Object.assign(new Error((result && result.message) || '云仓库返回异常'), {
        code: result && result.code, status: result?.status, diagnostic,
        ...(Number.isFinite(result?.retryAfterSeconds) ? { retryAfterSeconds: result!.retryAfterSeconds } : {}),
      });
    }
    if (!result) return reject(result);
    return parse<T>(result, reject);
  };
}
