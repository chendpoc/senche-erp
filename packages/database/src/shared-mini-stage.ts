import { z } from 'zod';
import type { NativeContext } from './native-auth.ts';
import { nativeIdentityDigest } from './native-auth.ts';
import { miniStageArgs, supportsMiniStage } from './stage.ts';
import { writeFingerprint } from './stage-write.ts';
import { failure, sharedRpc, targetEnvironment } from './shared-rpc.ts';

const hash = nativeIdentityDigest;
const object = (value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function supportsSharedMiniStage(env: string, action: unknown): action is string {
  return env === targetEnvironment && typeof action === 'string' &&
    !action.startsWith('rbac.') && supportsMiniStage(action);
}

export async function sharedMiniStage(
  event: { action?: unknown; args?: unknown },
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  phoneSecret: string,
  request: typeof fetch = fetch,
) {
  if (
    ctx.client !== 'miniprogram' ||
    !ctx.openId ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId) ||
    !ctx.appId ||
    !/^wx[A-Za-z0-9]{16,32}$/.test(ctx.appId)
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

  let fingerprint: string | null = null;
  try {
    if (key !== undefined) fingerprint = writeFingerprint(input, phoneSecret);
  } catch {
    return failure('INVALID_ARGUMENT');
  }
  const reply = await sharedRpc('senche_native_material_v1', {
    workspace,
    app_id: ctx.appId,
    identity_hash: hash(ctx.appId, ctx.openId),
    operation: event.action === 'excel.ledgerWorkbook' ? 'excel.ledger' : event.action,
    input,
    request_key: key ?? null,
    fingerprint,
  }, apiKey, request);
  if (!reply.ok) return reply;
  if (!reply.body || typeof reply.body !== 'object' || Array.isArray(reply.body)) return failure('UNAVAILABLE');
  if (event.action === 'excel.ledgerWorkbook') {
    const rows = z.object({ rows: z.array(z.record(z.string(), z.unknown())) }).safeParse(reply.body);
    if (!rows.success) return failure('UNAVAILABLE');
    const { buildLedgerWorkbook } = await import('./excel-ledger.ts');
    return { ok: true as const, data: { fileName: '样品台账.xlsx', base64: (await buildLedgerWorkbook(rows.data.rows)).toString('base64') } };
  }
  return { ok: true as const, data: reply.body };
}
