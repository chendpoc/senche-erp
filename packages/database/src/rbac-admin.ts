import { pageWindow, paginate } from './db/query.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';
import { hashPassword, revokeUserSessions } from './auth.ts';
import { denied, invalid, loadAccess, delegationGrants, delegableMenus } from './rbac-access.ts';
import type { Actor } from './rbac-access.ts';
import {
  audit,
  change,
  choice,
  existing,
  grantable,
  id,
  ids,
  label,
  links,
  locked,
  paging,
  parse,
  protectUser,
  revision,
  superUser,
} from './rbac-store.ts';

const resources = {
  departments: { table: 'sys_dept', cols: 'e.id,e.version,e.name,e.parent_id,e.head_user_id' },
  roles: {
    table: 'sys_role',
    cols: `e.id,e.version,e.name,e.data_scope,
    ARRAY(SELECT menu_id FROM sys_role_menu WHERE role_id=e.id AND deleted_at IS NULL ORDER BY menu_id) AS menu_ids,
    ARRAY(SELECT dept_id FROM sys_role_data_scope WHERE role_id=e.id AND deleted_at IS NULL AND dept_id IS NOT NULL ORDER BY dept_id) AS dept_ids,
    ARRAY(SELECT shelf_id FROM sys_role_data_scope WHERE role_id=e.id AND deleted_at IS NULL AND shelf_id IS NOT NULL ORDER BY shelf_id) AS shelf_ids,
    ARRAY(SELECT category_id FROM sys_role_data_scope WHERE role_id=e.id AND deleted_at IS NULL AND category_id IS NOT NULL ORDER BY category_id) AS category_ids,
    ARRAY(SELECT workspace_id FROM sys_role_data_scope WHERE role_id=e.id AND deleted_at IS NULL AND workspace_id IS NOT NULL ORDER BY workspace_id) AS workspace_ids`,
  },
  menus: { table: 'sys_menu', cols: 'e.id,e.version,e.name,e.parent_id,e.type,e.client_scope' },
  users: {
    table: 'sys_user',
    cols: `e.id,e.version,e.name,e.status,e.username,e.dept_id,e.phone_masked,
    e.service_fields->'profile' AS profile,
    EXISTS(SELECT FROM sys_user_identity WHERE user_id=e.id AND provider='wechat_openid_sha256' AND deleted_at IS NULL) AS wechat_bound,
    EXISTS(SELECT FROM sys_user_role WHERE user_id=e.id AND deleted_at IS NULL AND inbound_confirm) AS inbound_confirm,
    ARRAY(SELECT role_id FROM sys_user_role WHERE user_id=e.id AND deleted_at IS NULL ORDER BY role_id) AS role_ids`,
  },
} as const;
export type Resource = keyof typeof resources;
export const roleFields = {
  name: label,
  data_scope: choice,
  menu_ids: ids,
  dept_ids: ids.optional(),
  shelf_ids: ids.optional(),
  category_ids: ids.optional(),
  workspace_ids: ids.optional(),
};
export const userFields = {
  name: label,
  dept_id: id.nullable(),
  status: z.enum(['disabled', 'active']),
  role_ids: ids,
  inbound_confirm: z.boolean().optional(),
  username: label.nullable().optional(),
  password: z.string().min(10).max(128).optional(),
};
export const menuFields = {
  name: label,
  parent_id: id.nullable(),
  type: z.enum(['action', 'menu', 'directory']),
  client_scope: z.enum(['web', 'miniprogram', 'both']),
};
export const departmentFields = { name: label, parent_id: id.nullable(), head_user_id: id.nullable().optional() };
async function validateParent(tx: TransactionContext, table: string, node: string, parent?: string | null) {
  if (!parent) return;
  await existing(tx, table, [parent]);
  const { rowCount } = await tx.query(
    'WITH RECURSIVE tree AS (SELECT id FROM ' +
      table +
      ' WHERE id=$1 UNION SELECT n.id FROM ' +
      table +
      ' n JOIN tree t ON t.id=n.parent_id) SELECT 1 FROM tree WHERE id=$2',
    [node, parent],
  );
  if (rowCount) invalid();
}
async function roleUsers(tx: TransactionContext, role: string) {
  const { rows } = await tx.query<{ user_id: string }>(
    'SELECT DISTINCT user_id FROM sys_user_role WHERE role_id=$1 AND deleted_at IS NULL ORDER BY user_id',
    [role],
  );
  for (const { user_id } of rows) await revokeUserSessions(tx, user_id);
}
export async function admin(
  tx: TransactionContext,
  actor: Actor,
  resource: Resource,
  operation: string,
  input: unknown,
) {
  const { table, cols } = resources[resource];
  if (resource === 'roles' && operation === 'options') {
    const { roleId } = parse(z.strictObject({ roleId: id.optional() }), input);
    const root = await superUser(tx, actor.userId);
    let scope = 'SELF';
    if (roleId) {
      if (roleId === 'super_admin') denied();
      await grantable(tx, actor, [roleId]);
      scope = (await tx.query('SELECT data_scope FROM sys_role WHERE id=$1', [roleId])).rows[0].data_scope;
    }
    if (!root) {
      const menus = delegableMenus(await delegationGrants(tx, actor.userId), scope, roleId);
      return { menus: [...menus.values()], departments: [], shelves: [], categories: [], workspaces: [], canSetScope: false };
    }
    const choices = async (table: 'sys_menu' | 'sys_dept' | 'biz_shelf' | 'biz_category') =>
      (await tx.query('SELECT id,name FROM ' + table + ' WHERE deleted_at IS NULL ORDER BY id')).rows;
    return { menus: await choices('sys_menu'), departments: await choices('sys_dept'),
      shelves: await choices('biz_shelf'), categories: await choices('biz_category'),
      workspaces: (await tx.query('SELECT workspace_id AS id FROM gateway_workspace WHERE singleton')).rows, canSetScope: true };
  }
  if (operation === 'list') {
    const { page, pageSize } = parse(z.strictObject(paging), input);
    const { rows } = await tx.query(
      'SELECT ' + cols + ' FROM ' + table + ' e WHERE e.deleted_at IS NULL ORDER BY e.id LIMIT $1 OFFSET $2',
      [...pageWindow(page, pageSize)],
    );
    const resultPage = paginate(rows, pageSize);
    return { rows: resultPage.rows, page, pageSize, hasMore: resultPage.hasMore };
  }
  const creating = operation === 'create';
  if (!creating && !['update', 'delete', 'resetPassword'].includes(operation)) invalid();
  const key = creating
    ? { id: parse(z.object({ id: id.optional() }), input).id ?? randomUUID(), version: 0 }
    : parse(z.object(revision), input);
  const current = creating ? null : await locked(tx, table, key);
  const root = await superUser(tx, actor.userId);
  if (!root && resource === 'roles' && !creating) await grantable(tx, actor, [key.id]);
  if (!root && resource === 'menus' && !creating) {
    const permitted = (await loadAccess(tx, actor.userId, actor.clientScope)).permissions;
    if (!permitted.includes(key.id)) denied();
  }
  if (resource === 'roles' && key.id === 'super_admin') denied();
  if (resource === 'users') await protectUser(tx, actor, key.id, operation === 'delete');
  if (operation === 'delete') {
    parse(z.strictObject(revision), input);
    if (
      resource === 'departments' &&
      (key.id === 'root' ||
        (
          await tx.query(
            `SELECT 1 FROM sys_user WHERE dept_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM sys_dept WHERE parent_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM sys_mp_allowlist WHERE dept_id=$1 AND deleted_at IS NULL
      UNION ALL SELECT 1 FROM sys_role_data_scope WHERE dept_id=$1 AND deleted_at IS NULL LIMIT 1`,
            [key.id],
          )
        ).rowCount)
    )
      invalid();
    if (
      resource === 'menus' &&
      (await tx.query('SELECT 1 FROM sys_menu WHERE parent_id=$1 AND deleted_at IS NULL LIMIT 1', [key.id]))
        .rowCount
    )
      invalid();
    if (resource === 'roles') await roleUsers(tx, key.id);
    const result = await change(tx, table, key, { deleted_at: new Date() });
    if (resource === 'users') {
      await revokeUserSessions(tx, key.id);
      result.version++;
    }
    await audit(tx, actor, 'rbac.' + resource + '.delete', key.id);
    return result;
  }
  if (operation === 'resetPassword') {
    if (resource !== 'users') invalid();
    const { password } = parse(z.strictObject({ ...revision, password: z.string().min(10).max(128) }), input);
    const result = await change(tx, table, key, { password_hash: await hashPassword(password) });
    await revokeUserSessions(tx, key.id);
    await audit(tx, actor, 'rbac.users.resetPassword', key.id);
    return { ...result, version: result.version + 1 };
  }
  const fields: Record<string, unknown> = {};
  let inboundConfirm: boolean | undefined;
  let roles: string[] | undefined;
  let menus: string[] | undefined;
  let departments: string[] | undefined;
  let shelves: string[] | undefined;
  let categories: string[] | undefined;
  let workspaces: string[] | undefined;
  const modify = <T extends z.ZodRawShape>(shape: T) => {
    const schema = z.strictObject(shape);
    if (creating) return parse(schema.extend({ id: id.optional() }), input);
    return parse(schema.partial().extend(revision), input);
  };
  if (resource === 'menus') {
    const data = modify(menuFields);
    await validateParent(tx, table, key.id, data.parent_id);
    Object.assign(fields, {
      name: data.name,
      parent_id: data.parent_id,
      type: data.type,
      client_scope: data.client_scope,
    });
  } else if (resource === 'departments') {
    const data = modify(departmentFields);
    await validateParent(tx, table, key.id, data.parent_id);
    if (key.id === 'root' && data.parent_id) invalid();
    if (data.head_user_id) {
      if (!(await tx.query("SELECT id FROM sys_user WHERE id=$1 AND status='active' AND deleted_at IS NULL FOR SHARE",[data.head_user_id])).rowCount) invalid();
    }
    Object.assign(fields, { name: data.name, parent_id: data.parent_id, head_user_id:data.head_user_id });
  } else if (resource === 'roles') {
    const data = modify(roleFields);
    menus = data.menu_ids;
    departments = data.dept_ids;
    shelves = data.shelf_ids;
    categories = data.category_ids;
    workspaces = data.workspace_ids;
    if (!root) {
      const scope = data.data_scope ?? current?.data_scope;
      if (data.data_scope && data.data_scope !== 'SELF' && data.data_scope !== current?.data_scope) denied();
      // A partial update inherits both the scope and any omitted permissions.
      const effectiveMenus = menus ?? (await tx.query<{ menu_id: string }>(
        'SELECT menu_id FROM sys_role_menu WHERE role_id=$1 AND deleted_at IS NULL', [key.id],
      )).rows.map(row => row.menu_id);
      const allowed = delegableMenus(await delegationGrants(tx, actor.userId), scope,
        scope === current?.data_scope ? key.id : undefined);
      if (effectiveMenus.some(permission => !allowed.has(permission))) denied();
      // Scoped role editors may preserve an existing custom selector, never replace it.
      if (scope === 'CUSTOM' && (departments || shelves || categories || workspaces)) denied();
      if (departments?.length || shelves?.length || categories?.length || workspaces?.length) denied();
    }
    if (menus) await existing(tx, 'sys_menu', menus);
    if (departments) await existing(tx, 'sys_dept', departments);
    if (shelves) await existing(tx, 'biz_shelf', shelves);
    if (categories) await existing(tx, 'biz_category', categories);
    if (workspaces?.length && (await tx.query('SELECT workspace_id FROM gateway_workspace WHERE singleton AND workspace_id=ANY($1) FOR SHARE',[workspaces])).rowCount !== workspaces.length)
      invalid();
    if ((data.data_scope ?? current?.data_scope) !== 'CUSTOM' && (departments?.length || shelves?.length || categories?.length || workspaces?.length))
      invalid();
    if (data.data_scope && data.data_scope !== 'CUSTOM') {
      departments = [];
      shelves = [];
      categories = [];
      workspaces = [];
    }
    Object.assign(fields, { name: data.name, data_scope: data.data_scope });
  } else {
    const data = modify(userFields);
    if (!creating && data.password !== undefined) invalid();
    if (data.dept_id) await existing(tx, 'sys_dept', [data.dept_id]);
    inboundConfirm = data.inbound_confirm;
    if (inboundConfirm !== undefined && (!root || actor.clientScope !== 'web')) denied();
    roles = data.role_ids;
    if (roles) {
      await grantable(tx, actor, roles);
      if (key.id === actor.userId && root && !roles.includes('super_admin')) denied();
    }
    if (key.id === actor.userId && root && data.status === 'disabled') denied();
    Object.assign(fields, {
      name: data.name,
      dept_id: data.dept_id,
      status: data.status,
      username: data.username,
    });
    if (data.password) fields.password_hash = await hashPassword(data.password);
  }
  const supplied = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
  if (inboundConfirm === undefined && !Object.keys(supplied).length && ![roles, menus, departments, shelves, categories, workspaces].some(Boolean)) invalid();
  let result;
  if (creating) {
    const keys = ['id', ...Object.keys(supplied)];
    result = (
      await tx.query(
        'INSERT INTO ' +
          table +
          ' (' +
          keys.join(',') +
          ') VALUES (' +
          keys.map((_, i) => '$' + (i + 1)).join(',') +
          ') RETURNING id,version',
        [key.id, ...Object.values(supplied)],
      )
    ).rows[0];
  } else result = await change(tx, table, key, supplied);
  if (roles) await links(tx, 'sys_user_role', 'user_id', 'role_id', key.id, roles);
  if (inboundConfirm !== undefined) {
    const grant = await tx.query(
      `UPDATE sys_user_role SET inbound_confirm=$2,version=version+1,updated_at=now()
       WHERE user_id=$1 AND role_id='internal_buyer' AND deleted_at IS NULL`,
      [key.id, inboundConfirm],
    );
    if (!grant.rowCount) invalid();
  }
  if (menus) await links(tx, 'sys_role_menu', 'role_id', 'menu_id', key.id, menus);
  for (const [col, items] of [
    ['dept_id', departments],
    ['shelf_id', shelves],
    ['category_id', categories],
    ['workspace_id', workspaces],
  ] as const)
    if (items) {
      await tx.query('DELETE FROM sys_role_data_scope WHERE role_id=$1 AND ' + col + ' IS NOT NULL', [
        key.id,
      ]);
      for (const value of items)
        await tx.query('INSERT INTO sys_role_data_scope (id,role_id,' + col + ') VALUES ($1,$2,$3)', [
          randomUUID(),
          key.id,
          value,
        ]);
    }
  if (!creating && resource === 'users') {
    await revokeUserSessions(tx, key.id);
    result.version++;
  }
  if (!creating && resource === 'roles') await roleUsers(tx, key.id);
  await audit(tx, actor, 'rbac.' + resource + '.' + operation, key.id, {
    ...(inboundConfirm === undefined ? {} : { inbound_confirm: inboundConfirm }),
    fields: Object.keys(supplied).filter((k) => k !== 'password_hash'),
  });
  return result;
}
