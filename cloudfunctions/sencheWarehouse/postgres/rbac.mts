import type { TransactionContext } from './database.mts';
import { admin } from './rbac-admin.mts';
import type { Resource } from './rbac-admin.mts';
import { allowlist } from './rbac-allowlist.mts';
import { conflict, invalid, requirePermissions } from './rbac-access.mts';
import type { Actor } from './rbac-access.mts';
import { dbError } from './rbac-store.mts';
export * from './rbac-access.mts';

export async function dispatchRbac(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown = {},
  phoneSecret: string,
) {
  const [domain, resource, operation, ...rest] = action.split('.');
  if (rest.length) invalid();
  const permission =
    domain === 'allowlist'
      ? resource === 'list'
        ? 'mp:allowlist:view'
        : 'mp:allowlist:manage'
      : domain === 'rbac' &&
        (
          {
            departments: 'sys:user:manage',
            users: 'sys:user:manage',
            roles: 'sys:role:manage',
            menus: 'sys:menu:manage',
          } as Record<string, string>
        )[resource];
  if (!permission) invalid();
  if (domain === 'allowlist' && operation) invalid();
  if (domain === 'rbac' && !['departments', 'users', 'roles', 'menus'].includes(resource)) invalid();
  // Serialize concurrent policy edits (including tree reparenting and role replacements).
  if (resource !== 'list' && resource !== 'options' && operation !== 'list' && operation !== 'options') {
    const lock = await tx.query('SELECT pg_try_advisory_xact_lock(78401103) AS acquired');
    if (!lock.rows[0].acquired) conflict();
  }
  await requirePermissions(tx, actor, [permission]);
  try {
    return domain === 'allowlist'
      ? await allowlist(tx, actor, resource, input, phoneSecret)
      : await admin(tx, actor, resource as Resource, operation, input);
  } catch (error) {
    return dbError(error);
  }
}
