import { errorCode, type DataScope, type ClientScope } from '@senche/constants';
import { AppError } from './actions/app-error.ts';
import { applyDataScope, effective } from './db/sample-scope.ts';
export { approvedDemoWorkspaceId } from './db/sample-scope.ts';
import { pageWindow, paginate } from './db/query.ts';
import type { TransactionContext } from './database.ts';

export type Actor = { userId: string; clientScope: ClientScope };
type Menu = { id: string; name: string; type: string; parent_id: string | null; client_scope: string };
type Scope = DataScope;
export class RbacError extends AppError {
  constructor(status: number, code: string) {
    super(code, code, status);
  }
}
export function denied(): never {
  throw new RbacError(403, errorCode.forbidden);
}
export function invalid(): never {
  throw new RbacError(400, errorCode.invalidArgument);
}
export function conflict(): never {
  throw new RbacError(409, errorCode.conflictVersionMismatch);
}


type DelegationGrant = { role_id: string; id: string; name: string; data_scope: Scope };
export async function delegationGrants(tx: TransactionContext, userId: string) {
  const grants: DelegationGrant[] = [];
  for (const client of ['web', 'miniprogram']) {
    const { rows } = await tx.query<DelegationGrant>(
      'SELECT r.id AS role_id,m.id,m.name,r.data_scope ' + effective + ' ORDER BY m.id,r.id FOR SHARE OF u,ur,r,rm,m',
      [userId, client],
    );
    grants.push(...rows);
  }
  return grants;
}
// Relative scopes depend on the recipient. A delegated role can be reused intact;
// a different scoped role requires ALL for that permission, or SELF for a SELF role.
export function delegableMenus(grants: DelegationGrant[], scope: string, unchangedRoleId?: string) {
  return new Map(grants.filter(g => g.data_scope === 'ALL' ||
    (scope === 'SELF' && g.data_scope === 'SELF') ||
    (g.role_id === unchangedRoleId && g.data_scope === scope)
  ).map(g => [g.id, { id: g.id, name: g.name }]));
}

export async function loadAccess(tx: TransactionContext, userId: string, clientScope: Actor['clientScope']) {
  const result = await tx.query<Menu & { role_id: string }>(
    'SELECT r.id AS role_id,m.id,m.name,m.type,m.parent_id,m.client_scope ' +
      effective +
      ' ORDER BY m.id,r.id FOR SHARE OF u,ur,r,rm,m',
    [userId, clientScope],
  );
  return accessFromRows(result.rows);
}

export function accessFromRows(rows: (Menu & { role_id: string })[]) {
  const menuMap = new Map<string, Menu>();
  const roles = new Set<string>();
  for (const { role_id, ...menu } of rows) {
    roles.add(role_id);
    menuMap.set(menu.id, menu);
  }
  const menus: Menu[] = [];
  const visited = new Set<string>();
  function add(menu: Menu) {
    if (visited.has(menu.id)) return;
    visited.add(menu.id);
    const parent = menu.parent_id && menuMap.get(menu.parent_id);
    if (parent) add(parent);
    menus.push(menu);
  }
  for (const menu of menuMap.values()) add(menu);
  return { roleIds: [...roles], permissions: [...menuMap.keys()], menus };
}
export async function loadPermissions(
  tx: TransactionContext,
  userId: string,
  clientScope: Actor['clientScope'],
) {
  return (await loadAccess(tx, userId, clientScope)).permissions;
}
export async function requirePermissions(tx: TransactionContext, actor: Actor, codes: readonly string[]) {
  if (!codes.length) denied();
  await tx.query('SELECT pg_advisory_xact_lock_shared(78401103)');
  const actual = new Set(await loadPermissions(tx, actor.userId, actor.clientScope));
  if (codes.some((code) => !actual.has(code))) denied();
}
export async function resolveDataScope(tx: TransactionContext, actor: Actor, permission: string) {
  await tx.query('SELECT pg_advisory_xact_lock_shared(78401103)');
  const { rows } = await tx.query<{ data_scope: Scope }>(
    'SELECT r.data_scope ' + effective + ' AND m.id=$3 FOR SHARE OF u,ur,r,rm,m',
    [actor.userId, actor.clientScope, permission],
  );
  if (!rows.length) denied();
  return {
    all: rows.some((r) => r.data_scope === 'ALL'),
    scopes: [...new Set(rows.map((r) => r.data_scope))],
  };
}
export async function accessibleSampleIds(tx: TransactionContext, actor: Actor, permission: string, candidateIds?: string[]) {
  const scope = await resolveDataScope(tx, actor, permission);
  const scoped = applyDataScope(actor, permission);
  const filtered = candidateIds !== undefined;
  const select = scope.all
    ? 'SELECT id FROM biz_sample WHERE deleted_at IS NULL' + (filtered ? ' AND id=ANY($1::text[])' : '')
    : 'SELECT id FROM (' + scoped.sql + ') visible' + (filtered ? ' WHERE id=ANY($4::text[])' : '');
  const params: unknown[] = scope.all ? [] : scoped.parameters;
  if (filtered) params.push(candidateIds);
  const { rows } = await tx.query<{id:string}>(select + ' ORDER BY id', params);
  return rows.map(row => row.id);
}
export async function assertSampleAccess(
  tx: TransactionContext,
  actor: Actor,
  permission: string,
  id: string,
  lock: 'share' | 'update' = 'share',
) {
  await resolveDataScope(tx, actor, permission);
  const scoped = applyDataScope(actor, permission);
  const { rowCount } = await tx.query(
    scoped.sql + ' AND s.id=$4 ' + (lock === 'update' ? 'FOR UPDATE OF s' : 'FOR SHARE OF s'),
    [...scoped.parameters, id],
  );
  if (rowCount !== 1) denied();
}
export async function listAccessibleSamples(
  tx: TransactionContext,
  actor: Actor,
  permission: string,
  query: { ids?: string[]; page?: number; pageSize?: number } = {},
) {
  const { page = 1, pageSize = 50, ids } = query;
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(pageSize) ||
    pageSize < 1 ||
    pageSize > 200
  )
    invalid();
  await resolveDataScope(tx, actor, permission);
  const scoped = applyDataScope(actor, permission);
  const { rows } = await tx.query(
    scoped.sql +
      ' AND ($4::text[] IS NULL OR s.id=ANY($4)) ORDER BY s.created_at DESC,s.id LIMIT $5 OFFSET $6',
    [...scoped.parameters, ids ?? null, ...pageWindow(page, pageSize)],
  );
  return { page, pageSize, ...paginate(rows, pageSize) };
}
