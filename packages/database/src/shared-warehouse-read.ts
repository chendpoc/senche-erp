import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  decodeWarehouseFragments,
  decodeSampleFragments,
  decodeScopedFragments,
} from './gateway-fragments.ts';
import { decodeCoreRows } from './snapshot-codec.ts';
import { decodeFlowContexts, projectLegacyContexts } from './flow-runtime.ts';
import { sharedRpc, failure, targetEnvironment } from './shared-rpc.ts';
import { accessFromRows } from './rbac-access.ts';
import type { NativeContext } from './native-auth.ts';
import { nativeIdentityDigest } from './native-auth.ts';

const isCreatePreflight = (action: string | undefined, args: unknown) =>
  action === 'reviewCreate' || action === 'getCreateRequestResult' ||
  (Array.isArray(args) && (
    ((action === 'reserveSamplePhoto' || action === 'finalizeSamplePhoto') && args[1] === '') ||
    (action === 'uploadSampleSheet' && args[3] === '')
  ));

export function supportsSharedRead(env: string, action: string, args?: unknown) {
  return env === targetEnvironment && (action === 'getSnapshot' || action === 'getSample' || action === 'uploadImage' || isCreatePreflight(action, args));
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fields = z.record(z.string(), z.unknown());
const row = fields.and(
  z.object({ id: z.string(), version: z.number(), sort_order: z.number(), service_fields: fields }),
);
const fragment = z.object({
  path: z.string(),
  entry: z.string(),
  position: z.number(),
  body: z.unknown(),
  version: z.number(),
});
const access = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  parent_id: z.string().nullable(),
  role_id: z.string(),
  client_scope: z.string(),
});
const snapshot = z.object({
  core: z.record(z.string(), z.array(row)),
  fragments: z.array(fragment),
  bounded: z.boolean(),
  userId: z.string(),
  identity: z.string(),
  access: z.array(access).min(1),
  workflow: z.object({
    instances: z.array(fields),
    versions: z.array(fields),
    forms: z.array(fields),
    samples: z.array(fields),
    tasks: z.array(fields),
    categoryPaths: z.array(z.tuple([z.string(), z.array(z.string())])),
  }),
});
function materialize(reply: z.infer<typeof snapshot>, sampleId: string | null, client: NativeContext['client'] = 'miniprogram') {
  const core = decodeCoreRows(reply.core);
  const fragmentRows = reply.fragments as Parameters<typeof decodeWarehouseFragments>[0];
  const fragments = sampleId
    ? decodeSampleFragments(fragmentRows)
    : reply.bounded
      ? decodeScopedFragments(fragmentRows)
      : decodeWarehouseFragments(fragmentRows);
  if (!fragments.rows.size) throw new Error('Warehouse fragments are missing');
  const incoming = core.payload;
  const state = { ...fields.parse(fragments.payload.state), ...fields.parse(incoming.state) };
  const users = state.users as Record<string, unknown>[];
  state.userId = users[0]?.id;
  const people = { ...fields.parse(fragments.payload.people ?? {}), ...fields.parse(incoming.people ?? {}) };
  const view = {
    ...fragments.payload,
    ...incoming,
    state,
    ...(Object.keys(people).length ? { people } : {}),
  };
  const { permissions, roleIds } = accessFromRows(reply.access);
  for (const user of users) {
    if (user.id === reply.userId) {
      user.role = roleIds.includes('super_admin') || roleIds.includes('warehouse_manager')
        ? 'admin' : roleIds.includes('internal_buyer') ? 'internalBuyer' : 'buyer';
      user.sampleExport = permissions.includes('sample:export:xlsx');
    } else if (!user.role) user.role = 'buyer';
  }
  const sampleIds = [...core.rows.biz_sample.keys()];
  const principal = {
    clientScope: client,
    userId: reply.userId,
    identity: reply.identity,
    permissions,
    roleIds,
    ...(reply.bounded && { scopeIds: sampleIds }),
  };
  const actor = { userId: reply.userId, clientScope: principal.clientScope };
  const managed = decodeFlowContexts(reply.workflow as Parameters<typeof decodeFlowContexts>[0]);
  const sample = sampleId ? core.rows.biz_sample.get(sampleId) : undefined;
  const payload = JSON.stringify(view);
  const revisionHash = sample
    ? JSON.stringify([
        sample.id,
        sample.version,
        [...core.rows.biz_sample_attachment.values()]
          .filter((r) => r.sample_id === sample.id)
          .map((r) => [r.id, r.version])
          .sort(),
      ])
    : payload;
  return {
    payload,
    principal,
    revision: Number.parseInt(hash(revisionHash).slice(0, 13), 16),
    projectLegacy: projectLegacyContexts(managed, actor, roleIds, sampleIds),
  };
}

export async function sharedWarehouseRead<T>(
  event: { action?: string; args?: unknown },
  ctx: NativeContext,
  workspace: string,
  apiKey: string | undefined,
  render: (doc: ReturnType<typeof materialize>) => Promise<T>,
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
  const args = event.args ?? [];
  if (!supportsSharedRead(targetEnvironment, event.action ?? '', args) || !Array.isArray(args))
    return failure('INVALID_INPUT');
  const sampleId = event.action === 'getSample' ? args[0] : null;
  if (event.action === 'getSample' && (typeof sampleId !== 'string' || !sampleId))
    return failure('INVALID_INPUT');
  const identity = nativeIdentityDigest(ctx.appId, ctx.openId);
  const preflight = isCreatePreflight(event.action, args);
  const requestId = event.action === 'reviewCreate' ? args[1] : event.action === 'uploadSampleSheet' ? args[2] : args[0];
  if (preflight && (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{16,96}$/.test(requestId)))
    return failure('INVALID_INPUT');
  const reply = await sharedRpc('senche_native_read_v1', {
    workspace,
    app_id: ctx.appId,
    identity_hash: identity,
    sample_id_filter: sampleId,
    request_id: preflight ? requestId : null,
    scope_permission: preflight ? 'sample:record:create' : 'sample:list:view',
  }, apiKey, request);
  if (!reply.ok) return reply.code === 'FORBIDDEN' ? { ...reply, message: 'FORBIDDEN' } : reply;
  const parsed = snapshot.safeParse(reply.body);
  if (!parsed.success || parsed.data.identity !== identity) return failure('UNAVAILABLE');
  try {
    const doc = materialize(parsed.data, sampleId);
    if (preflight) {
      const result = z.object({ requestReceipts: fields }).parse(reply.body);
      const receiptKey = doc.principal.userId + ':' + requestId;
      if (Object.keys(result.requestReceipts).some(key => key !== receiptKey)) return failure('UNAVAILABLE');
      const payload = JSON.parse(doc.payload);
      payload.createRequests = result.requestReceipts;
      doc.payload = JSON.stringify(payload);
    }
    return await render(doc);
  } catch {
    return failure('UNAVAILABLE');
  }
}

export function materializeWebSnapshot(body: unknown) {
  return materialize(snapshot.parse(body), null, 'web');
}

export function materializeMpSnapshot(body: unknown) {
  return materialize(snapshot.parse(body), null);
}
