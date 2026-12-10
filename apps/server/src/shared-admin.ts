import { sharedRpc, failure } from '@senche/warehouse/postgres/shared-rpc';
import { sharedWebAllowlist } from '@senche/warehouse/postgres/shared-web-allowlist';
import { writeFingerprint } from './store.js';

export async function sharedAllowlist(
  action: string,
  input: unknown,
  accessToken: string,
  workspace: string,
  phoneSecret: string,
  apiKey: string,
  key?: string,
  request: typeof fetch = fetch,
) {
  const read = action === 'allowlist.list' || action === 'allowlist.options';
  if (!read && (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    return failure('INVALID_IDEMPOTENCY_KEY');
  return sharedWebAllowlist(
    action,
    [input],
    { client: 'web', accessToken, phoneSecret },
    workspace,
    apiKey,
    request,
    {
      requestKey: read ? null : key!,
      fingerprint: read ? null : writeFingerprint(input, phoneSecret),
    },
  );
}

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
