import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext } from './database.mts';
import { conflict, denied, invalid, loadAccess, RbacError } from './rbac-access.mts';
import type { Actor } from './rbac-access.mts';

export const id = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_.:/-]+$/);
export const ids = z
  .array(id)
  .max(200)
  .refine((a) => new Set(a).size === a.length);
export const label = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((s) => !/1[3-9]\d{9}/.test(s));
export const revision = { id, version: z.number().int().positive() };
export const paging = {
  page: z.number().int().min(1).max(100000).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
};
export const choice = z.enum(['ALL', 'DEPT_AND_CHILD', 'DEPT', 'SELF', 'CUSTOM']);
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) invalid();
  return result.data;
}
export async function audit(
  tx: TransactionContext,
  actor: Actor,
  action: string,
  objectId: string,
  detail: object = {},
) {
  await tx.query('INSERT INTO sys_audit_log (id,actor_id,action,object_id,detail) VALUES ($1,$2,$3,$4,$5)', [
    randomUUID(),
    actor.userId,
    action,
    objectId,
    JSON.stringify(detail),
  ]);
}
// Callers supply table and column names from module-local constants only.
export async function locked(tx: TransactionContext, table: string, key: { id: string; version: number }) {
  const { rows } = await tx.query(
    'SELECT * FROM ' + table + ' WHERE id=$1 AND version=$2 AND deleted_at IS NULL FOR UPDATE',
    [key.id, key.version],
  );
  if (!rows.length) conflict();
  return rows[0];
}
export async function change(
  tx: TransactionContext,
  table: string,
  key: { id: string; version: number },
  fields: Record<string, unknown>,
) {
  const values = Object.values(fields);
  const assignments = Object.keys(fields).map((k, i) => k + '=$' + (i + 1));
  assignments.push('version=version+1', 'updated_at=statement_timestamp()');
  const { rows } = await tx.query(
    'UPDATE ' +
      table +
      ' SET ' +
      assignments.join(', ') +
      ' WHERE id=$' +
      (values.length + 1) +
      ' AND version=$' +
      (values.length + 2) +
      ' AND deleted_at IS NULL RETURNING id,version',
    [...values, key.id, key.version],
  );
  if (!rows.length) conflict();
  return rows[0];
}
export async function existing(tx: TransactionContext, table: string, values: string[]) {
  if (
    values.length &&
    (
      await tx.query('SELECT id FROM ' + table + ' WHERE id=ANY($1) AND deleted_at IS NULL FOR SHARE', [
        values,
      ])
    ).rowCount !== values.length
  )
    invalid();
}

export async function links(
  tx: TransactionContext,
  table: string,
  left: string,
  right: string,
  owner: string,
  values: string[],
) {
  await tx.query(
    'UPDATE ' +
      table +
      ' SET deleted_at=now(),updated_at=now(),version=version+1 WHERE ' +
      left +
      '=$1 AND deleted_at IS NULL AND NOT (' +
      right +
      '=ANY($2))',
    [owner, values],
  );
  for (const value of values) {
    await tx.query(
      'INSERT INTO ' +
        table +
        ' (id,' +
        left +
        ',' +
        right +
        ') VALUES ($1,$2,$3) ON CONFLICT (' +
        left +
        ',' +
        right +
        ') DO UPDATE SET deleted_at=NULL,updated_at=now(),version=' +
        table +
        '.version+1 WHERE ' +
        table +
        '.deleted_at IS NOT NULL',
      [randomUUID(), owner, value],
    );
  }
}

export async function superUser(tx: TransactionContext, uid: string) {
  const { rowCount } = await tx.query(
    `SELECT ur.id FROM sys_user_role ur JOIN sys_role r ON r.id=ur.role_id AND r.deleted_at IS NULL
    WHERE ur.user_id=$1 AND ur.role_id='super_admin' AND ur.deleted_at IS NULL FOR SHARE OF ur,r`,
    [uid],
  );
  return !!rowCount;
}
export async function protectUser(
  tx: TransactionContext,
  actor: Actor,
  target: string,
  changingSelf = false,
) {
  if (await superUser(tx, target)) {
    if ((changingSelf && target === actor.userId) || !(await superUser(tx, actor.userId))) denied();
    return;
  }
  const links = await tx.query<{ role_id: string }>(
    'SELECT role_id FROM sys_user_role WHERE user_id=$1 AND deleted_at IS NULL',
    [target],
  );
  await grantable(
    tx,
    actor,
    links.rows.map((row) => row.role_id),
  );
}
export async function grantable(tx: TransactionContext, actor: Actor, roles: string[]) {
  await existing(tx, 'sys_role', roles);
  if ((await superUser(tx, actor.userId)) || !roles.length) return;
  if (roles.includes('super_admin')) denied();
  const web = await loadAccess(tx, actor.userId, 'web');
  const mp = await loadAccess(tx, actor.userId, 'miniprogram');
  const held = new Set([...web.roleIds, ...mp.roleIds]);
  const permissions = new Set([...web.permissions, ...mp.permissions]);
  const { rows } = await tx.query<{ id: string; data_scope: string; menu_id: string | null }>(
    `SELECT r.id,r.data_scope,rm.menu_id FROM sys_role r
    LEFT JOIN sys_role_menu rm ON rm.role_id=r.id AND rm.deleted_at IS NULL WHERE r.id=ANY($1)`,
    [roles],
  );
  const global = (
    await tx.query("SELECT 1 FROM sys_role WHERE id=ANY($1) AND data_scope='ALL' AND deleted_at IS NULL", [
      [...held],
    ])
  ).rowCount;
  for (const role of rows) {
    if (role.menu_id && !permissions.has(role.menu_id)) denied();
    if (!held.has(role.id) && role.data_scope !== 'SELF' && !global) denied();
  }
}
export function dbError(error: unknown): never {
  if (error && typeof error === 'object' && 'code' in error) {
    if (error.code === '23505') throw new RbacError(409, 'ALREADY_EXISTS');
    if (['23503', '23514', '23502'].includes(String(error.code))) invalid();
  }
  throw error;
}
