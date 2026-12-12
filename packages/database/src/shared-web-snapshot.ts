import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { AuthContext } from './auth.ts';
import { materializeWebSnapshot } from './shared-warehouse-read.ts';
import { sharedRpc, failure } from './shared-rpc.ts';

const require = createRequire(import.meta.url);
const { bindReadPrincipal, snapshot, validateState, mayViewSensitive, stripSensitiveResult } = require('./warehouse/index.ts');
const { filterOptions } = require('./export/index.ts');
const options = z.tuple([z.object({ exportOptions: z.boolean().optional() }).strict()]).or(z.tuple([]));

export async function sharedWebSnapshot(args: unknown, ctx: AuthContext, workspace: string,
  apiKey: string | undefined, request: typeof fetch = fetch) {
  if (ctx.client !== 'web' || !ctx.accessToken || !/^[a-f0-9]{64}$/.test(ctx.accessToken))
    return failure('UNAUTHORIZED');
  const parsed = options.safeParse(args);
  if (!parsed.success) return failure('INVALID_INPUT');
  if (!apiKey) return failure('AUTH_SETUP');
  const reply = await sharedRpc('senche_web_snapshot_v1', {
    workspace, access_hash: createHash('sha256').update(ctx.accessToken).digest('hex'),
  }, apiKey, request);
  if (!reply.ok) return reply;  if (!reply.ok) return reply;
  try {
    const doc = materializeWebSnapshot(reply.body);
    const { principal } = doc;
    const { state } = JSON.parse(doc.payload);
    state.userId = principal.userId;
    const member = state.users.find((u: {id: string}) => u.id === principal.userId);
    bindReadPrincipal(state, member, principal);
    validateState(state);
    const projected = doc.projectLegacy(snapshot(state), 'getSnapshot');
    const data = mayViewSensitive(state, member) ? projected : stripSensitiveResult(projected);
    if (!principal.permissions.includes('sys:user:manage'))
      data.users = data.users.filter((u: {id: string}) => u.id === principal.userId);
    if (parsed.data[0]?.exportOptions && principal.permissions.includes('sample:export:xlsx'))
      data.exportFilterOptions = filterOptions(data);
    if (principal.roleIds.includes('internal_buyer') && !principal.roleIds.includes('super_admin') &&
      !principal.roleIds.includes('warehouse_manager')) data.user.role = 'internalBuyer';
    return { ok: true as const, data: { ...data, revision: doc.revision,
      workspace: { id: workspace, memberId: principal.userId, accountId: principal.identity },
      permissions: principal.permissions, roleIds: principal.roleIds } };
  } catch { return failure('UNAVAILABLE'); }
}
