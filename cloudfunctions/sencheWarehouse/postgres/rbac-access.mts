import type { TransactionContext } from './database.mts';

export type Actor = { userId: string; clientScope: 'web' | 'miniprogram' };
type Menu = { id: string; name: string; type: string; parent_id: string | null; client_scope: string };
type Scope = 'ALL' | 'SELF' | 'DEPT' | 'DEPT_AND_CHILD' | 'CUSTOM';
export class RbacError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}
export function denied(): never {
  throw new RbacError(403, 'FORBIDDEN');
}
export function invalid(): never {
  throw new RbacError(400, 'INVALID_ARGUMENT');
}
export function conflict(): never {
  throw new RbacError(409, 'CONFLICT_VERSION_MISMATCH');
}

// The dedicated demo requires the warehouse owner's individual approval in addition
// to a role grant. Production workspaces retain the normal role/data-scope policy.
export const approvedDemoWorkspaceId = '65bfcd63b4754c74';
const effective = `FROM sys_user u JOIN sys_user_role ur ON ur.user_id=u.id AND ur.deleted_at IS NULL
 JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
 JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL
 JOIN sys_menu m ON m.id=rm.menu_id AND m.deleted_at IS NULL
 WHERE u.id=$1 AND u.status='active' AND u.deleted_at IS NULL AND m.client_scope IN ('both',$2)
 AND (m.id <> 'sample:export:xlsx' OR u.service_fields #> '{attributes,sampleExport}' = 'true'::jsonb
 OR NOT EXISTS (SELECT 1 FROM gateway_workspace gw WHERE gw.singleton AND gw.workspace_id IN ('${approvedDemoWorkspaceId}', 'c6cdd4ea81daaa32', '3dcb4208a93909f4', 'a5aa78e211f95189')))`;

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
// Only a role that grants the current operation contributes its data scope.
const sampleSql = `WITH RECURSIVE grants AS (SELECT r.id,r.data_scope,u.dept_id ${effective} AND m.id=$3),
 departments AS (SELECT d.id FROM sys_dept d JOIN grants g ON g.dept_id=d.id
   WHERE g.data_scope='DEPT_AND_CHILD' AND d.deleted_at IS NULL
   UNION SELECT d.id FROM sys_dept d JOIN departments p ON d.parent_id=p.id WHERE d.deleted_at IS NULL)
 SELECT s.id,s.name,s.code,s.status,s.owner_id,s.category_id,s.supplier,s.brand,s.delivery_mode,s.extra_data,s.version,s.created_at,s.updated_at
 FROM biz_sample s LEFT JOIN sys_user owner ON owner.id=s.owner_id AND owner.deleted_at IS NULL
 WHERE s.deleted_at IS NULL AND (
 EXISTS (SELECT 1 FROM grants WHERE data_scope='ALL')
 OR (EXISTS(SELECT 1 FROM grants WHERE data_scope='SELF') AND
     (s.owner_id=$1 OR s.extra_data->>'submitterId'=$1 OR EXISTS (
       SELECT 1 FROM wf_instance i JOIN wf_task t ON t.instance_id=i.id
       WHERE i.sample_id=s.id AND (t.assignee_user_id=$1 OR (t.assignee_user_id IS NULL AND t.assignee_role_id IN (SELECT id FROM grants WHERE data_scope='SELF')))
       AND t.status IN ('active','pending','open','ready','needs_rework')
       AND i.status IN ('active','in_progress','running') AND i.deleted_at IS NULL AND t.deleted_at IS NULL)))
 OR owner.dept_id IN (SELECT dept_id FROM grants WHERE data_scope='DEPT') OR owner.dept_id IN (SELECT id FROM departments)
 OR EXISTS (SELECT 1 FROM grants g JOIN sys_role_data_scope ds ON ds.role_id=g.id AND ds.deleted_at IS NULL
     WHERE g.data_scope='CUSTOM' AND (ds.dept_id=owner.dept_id
       OR EXISTS (SELECT 1 FROM gateway_workspace gw WHERE gw.singleton AND gw.workspace_id=ds.workspace_id)
       OR EXISTS (SELECT 1 FROM biz_category c WHERE c.id=s.category_id AND c.id=ds.category_id AND c.deleted_at IS NULL)
       OR EXISTS (
       SELECT 1 FROM biz_sample_unit unit JOIN biz_shelf shelf ON shelf.id=unit.shelf_id AND shelf.deleted_at IS NULL WHERE unit.sample_id=s.id AND unit.shelf_id=ds.shelf_id AND unit.deleted_at IS NULL))))`;
export async function accessibleSampleIds(tx: TransactionContext, actor: Actor, permission: string, candidateIds?: string[]) {
  const scope = await resolveDataScope(tx, actor, permission);
  const filtered = candidateIds !== undefined;
  const select = scope.all
    ? 'SELECT id FROM biz_sample WHERE deleted_at IS NULL' + (filtered ? ' AND id=ANY($1::text[])' : '')
    : 'SELECT id FROM (' + sampleSql + ') visible' + (filtered ? ' WHERE id=ANY($4::text[])' : '');
  const params: unknown[] = scope.all ? [] : [actor.userId, actor.clientScope, permission];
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
  const { rowCount } = await tx.query(
    sampleSql + ' AND s.id=$4 ' + (lock === 'update' ? 'FOR UPDATE OF s' : 'FOR SHARE OF s'),
    [actor.userId, actor.clientScope, permission, id],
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
  const { rows } = await tx.query(
    sampleSql +
      ' AND ($4::text[] IS NULL OR s.id=ANY($4)) ORDER BY s.created_at DESC,s.id LIMIT $5 OFFSET $6',
    [actor.userId, actor.clientScope, permission, ids ?? null, pageSize + 1, (page - 1) * pageSize],
  );
  return { page, pageSize, rows: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}
