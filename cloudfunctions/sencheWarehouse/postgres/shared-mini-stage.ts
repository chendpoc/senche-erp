import { createHash } from 'node:crypto';
import type { AuthContext } from './auth.ts';
import { miniStageArgs, supportsMiniStage } from './stage.ts';
import { writeFingerprint } from './stage-write.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const object = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function supportsSharedMiniStage(env: string, action: unknown): action is string {
  return env === targetEnvironment && typeof action === 'string' &&
    !action.startsWith('rbac.') && supportsMiniStage(action);
}

export async function sharedMiniStage(
  event: { action?: unknown; args?: unknown },
  ctx: AuthContext,
  workspace: string,
  apiKey: string | undefined,
  phoneSecret: string,
  request: typeof fetch = fetch,
) {
  if (
    ctx.client !== 'miniprogram' ||
    !ctx.openId ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId) ||
    !ctx.accessToken ||
    !/^[a-f0-9]{64}$/.test(ctx.accessToken)
  )
    return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  if (!supportsSharedMiniStage(targetEnvironment, event.action) || !Array.isArray(event.args))
    return failure('INVALID_ARGUMENT');

  let staged: ReturnType<typeof miniStageArgs>;
  try {
    staged = miniStageArgs(event.action, event.args);
  } catch {
    return failure('INVALID_ARGUMENT');
  }
  const { input, key } = staged;
  if (key !== undefined && (typeof key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
    return failure('INVALID_IDEMPOTENCY_KEY');

  const accessHash = hash(ctx.accessToken);
  const actor = await sharedRpc('senche_stage_auth_v1', {
    workspace,
    operation: 'profile',
    input: { access: accessHash, client: 'miniprogram' },
  }, apiKey, request);
  if (!actor.ok) return actor;
  if (object(actor.body).identity !== hash(ctx.openId)) return failure('UNAUTHORIZED');

  let fingerprint: string | null = null;
  try {
    if (key !== undefined) fingerprint = writeFingerprint(input, phoneSecret);
  } catch {
    return failure('INVALID_ARGUMENT');
  }
  const reply = await sharedRpc('senche_material_v1', {
    workspace,
    access_hash: accessHash,
    client: 'miniprogram',
    operation: event.action,
    input,
    request_key: key ?? null,
    fingerprint,
  }, apiKey, request);
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  return { ok: true as const, data: reply.body };
}
