import { errorCode, httpHeader, warehouseAction, webAction } from '@senche/constants';
import { parseApiResponse, type RequestConfig } from '@senche/request';

const keyedCommands = new Set<string>([
  webAction.flow.workflowSaveDraft,
  webAction.flow.workflowPublish,
  webAction.flow.workflowStart,
  webAction.flow.onsitePublish,
  webAction.flow.onsiteActivate,
]);
const loginActions = new Set<string>([webAction.auth.webLogin, webAction.auth.webLogout]);
const scopedDraftActions = new Set<string>([
  webAction.flow.workflowSaveDraft,
  webAction.flow.workflowPublish,
]);

// These BFF actions already carry an operation-owned key in the JSON contract.
function operationKey({ action, args }: RequestConfig): string | undefined {
  const command = args[0];
  let value: unknown;
  if (action === webAction.sample.saveSample || action === webAction.excel.exportSamplesXlsx)
    value = args[2];
  else if (
    keyedCommands.has(action) &&
    command &&
    typeof command === 'object' &&
    'requestId' in command
  )
    value = command.requestId;
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value) ? value : undefined;
}

export function createTransport(clearDesk: () => void) {
  let renewingWebSession: Promise<void> | undefined;
  async function api<T>(
    action: string,
    args: unknown[] = [],
    rev?: number,
    retry = true,
  ): Promise<T> {
    const config: RequestConfig = { action, args, revision: rev };
    const key = operationKey(config);
    const response = await fetch('/mini', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(key ? { [httpHeader.idempotencyKey]: key } : {}),
      },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(config),
    });
    const result: import('@senche/types').ApiResponse<T> = await response.json();
    return parseApiResponse<T>(result, async (result) => {
      if (
        retry &&
        response.status === 401 &&
        result.code === errorCode.unauthorized &&
        !action.startsWith('auth.') &&
        !loginActions.has(action)
      ) {
        renewingWebSession ??= api<void>(warehouseAction.authRefresh, [], undefined, false).finally(
          () => {
            renewingWebSession = undefined;
          },
        );
        await renewingWebSession;
        return api<T>(action, args, rev, false);
      }
      if (
        (response.status === 401 && action !== webAction.auth.webLogin) ||
        (result.code === errorCode.scope && scopedDraftActions.has(action))
      )
        clearDesk();
      throw Object.assign(new Error(result.message || '操作未完成，请重试'), {
        status: response.status,
        code: result.code,
      });
    });
  }
  return api;
}

export type WebTransport = ReturnType<typeof createTransport>;
export type WebAction = <T>(args?: unknown[], revision?: number) => Promise<T>;

export function bindAction(send: WebTransport, action: string): WebAction {
  return (args, revision) => send(action, args, revision);
}
