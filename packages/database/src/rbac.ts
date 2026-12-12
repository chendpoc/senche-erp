import type { TransactionContext } from './database.ts';
import { admin } from './rbac-admin.ts';
import type { Resource } from './rbac-admin.ts';
import { conflict, invalid, requirePermissions } from './rbac-access.ts';
import type { Actor } from './rbac-access.ts';
import { dbError } from './rbac-store.ts';
export * from './rbac-access.ts';

export async function dispatchRbac(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  input: unknown = {},
  _phoneSecret: string,
) {
  const [domain, resource, operation, ...rest] = action.split('.');
  if (domain !== 'rbac' || rest.length || !['departments', 'users', 'roles', 'menus'].includes(resource)) invalid();
  const permission = ({
    departments: 'sys:user:manage',
    users: 'sys:user:manage',
    roles: 'sys:role:manage',
    menus: 'sys:menu:manage',
  } as Record<string, string>)[resource];
  if (!permission) invalid();
  if (resource !== 'list' && resource !== 'options' && operation !== 'list' && operation !== 'options') {
    const lock = await tx.query('SELECT pg_try_advisory_xact_lock(78401103) AS acquired');
    if (!lock.rows[0].acquired) conflict();
  }
  await requirePermissions(tx, actor, [permission]);
  try {
    return await admin(tx, actor, resource as Resource, operation, input);
  } catch (error) {
    return dbError(error);
  }
}
