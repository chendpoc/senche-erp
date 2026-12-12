import { sharedRpc } from '@senche/database/shared-rpc';

export async function sharedReadiness(
  workspace: string,
  apiKey: string,
  required: ReadonlyArray<readonly [string, string]>,
  request: typeof fetch = fetch,
): Promise<boolean> {
  const reply = await sharedRpc(
    'senche_stage_one_ready_v1',
    { workspace, required },
    apiKey,
    request,
  );
  return (
    reply.ok &&
    typeof reply.body === 'object' &&
    reply.body !== null &&
    'ready' in reply.body &&
    reply.body.ready === true
  );
}
