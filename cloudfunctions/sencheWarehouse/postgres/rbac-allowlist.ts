import { pageWindow, paginate } from './db/query.ts';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';
import { phoneNumberFields, revokeUserSessions } from './auth.ts';
import type { Actor } from './rbac-access.ts';
import { denied, invalid, RbacError } from './rbac-access.ts';
import {
  audit,
  change,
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
import { importRows } from './rbac-import.ts';

const time = z.iso.datetime({ offset: true }).nullable();
const presets = {
  dept_id: id.nullable(),
  preset_role_ids: ids.refine((a) => a.length > 0),
  name: label.nullable().optional(),
  valid_from: time.optional(),
  expires_at: time.optional(),
};
const phone = z.string().min(1).max(32);
function numberFields(raw: string, secret: string) {
  try {
    return phoneNumberFields(raw, secret);
  } catch {
    return invalid();
  }
}
function checkDates(start: string | Date | null | undefined, end: string | Date | null | undefined) {
  if (start && end && new Date(start).getTime() >= new Date(end).getTime()) invalid();
}
async function validatePresets(
  tx: TransactionContext,
  actor: Actor,
  dept: string | null | undefined,
  roles?: string[],
) {
  if (dept) await existing(tx, 'sys_dept', [dept]);
  if (roles) await grantable(tx, actor, roles);
}
async function insert(
  tx: TransactionContext,
  actor: Actor,
  phoneHmac: string,
  phoneMasked: string,
  preset: {
    name?: string | null;
    dept_id: string | null;
    valid_from?: string | null;
    expires_at?: string | null;
    preset_role_ids: string[];
  },
  skipDuplicate: boolean,
) {
  const result = await tx.query(
    `INSERT INTO sys_mp_allowlist (id,phone_hmac,phone_masked,preset_name,dept_id,valid_from,expires_at,active)
    VALUES ($1,$2,$3,$4,$5,$6,$7,true) ON CONFLICT (phone_hmac) DO NOTHING RETURNING id,version`,
    [
      randomUUID(),
      phoneHmac,
      phoneMasked,
      preset.name ?? null,
      preset.dept_id,
      preset.valid_from ?? null,
      preset.expires_at ?? null,
    ],
  );
  if (!result.rowCount) {
    if (skipDuplicate) return null;
    throw new RbacError(409, 'ALREADY_EXISTS');
  }
  await links(
    tx,
    'sys_mp_allowlist_role',
    'allowlist_id',
    'role_id',
    result.rows[0].id,
    preset.preset_role_ids,
  );
  await audit(tx, actor, 'allowlist.create', result.rows[0].id, { phone_masked: phoneMasked });
  return result.rows[0];
}
export async function allowlist(
  tx: TransactionContext,
  actor: Actor,
  operation: string,
  input: unknown,
  secret: string,
) {
  if (operation === 'options') {
    const roles = [];
    const candidates = await tx.query<{ id: string; name: string }>(
      'SELECT id,name FROM sys_role WHERE deleted_at IS NULL ORDER BY id',
    );
    for (const role of candidates.rows) {
      try {
        await grantable(tx, actor, [role.id]);
        roles.push(role);
      } catch (e) {
        if (!(e instanceof RbacError && e.status === 403)) throw e;
      }
    }
    const { rows: departments } = await tx.query(
      'SELECT id,name FROM sys_dept WHERE deleted_at IS NULL ORDER BY id',
    );
    return { roles, departments };
  }
  if (operation === 'list') {
    const { page, pageSize, search, active } = parse(
      z.strictObject({ ...paging, search: z.string().max(64).optional(), active: z.boolean().optional() }),
      input,
    );
    let hash: string | null = null;
    if (search)
      try {
        hash = phoneNumberFields(search, secret).phoneHmac;
      } catch {
        /* Display-name/last-four search. */
      }
    const { rows } = await tx.query(
      `SELECT a.id,a.version,a.phone_masked,a.preset_name,a.dept_id,a.active,a.valid_from,a.expires_at,
      a.bind_status,a.bound_user_id,ARRAY(SELECT role_id FROM sys_mp_allowlist_role WHERE allowlist_id=a.id AND deleted_at IS NULL ORDER BY role_id) AS preset_role_ids
      FROM sys_mp_allowlist a WHERE a.deleted_at IS NULL AND ($1::boolean IS NULL OR a.active=$1)
      AND ($2::text IS NULL OR a.phone_hmac=$3 OR strpos(lower(coalesce(a.preset_name,'')),lower($2))>0 OR strpos(a.phone_masked,$2)>0)
      ORDER BY a.created_at DESC,a.id LIMIT $4 OFFSET $5`,
      [active ?? null, search || null, hash, ...pageWindow(page, pageSize)],
    );
    const resultPage = paginate(rows, pageSize);
    return { rows: resultPage.rows, page, pageSize, hasMore: resultPage.hasMore };
  }
  if (operation === 'create') {
    const data = parse(z.strictObject({ ...presets, phone }), input);
    await validatePresets(tx, actor, data.dept_id, data.preset_role_ids);
    checkDates(data.valid_from, data.expires_at);
    const { phoneHmac, phoneMasked } = numberFields(data.phone, secret);
    return insert(tx, actor, phoneHmac, phoneMasked, data, false);
  }
  if (operation === 'batchImport') {
    const data = parse(
      z.strictObject({
        ...presets,
        format: z.enum(['csv', 'xlsx']),
        content: z.string().min(1).max(1400000),
      }),
      input,
    );
    await validatePresets(tx, actor, data.dept_id, data.preset_role_ids);
    checkDates(data.valid_from, data.expires_at);
    const report = { added: 0, duplicates: 0, errors: [] as { row: number; message: string }[] };
    for (const row of await importRows(data.format, data.content)) {
      let number;
      const person = label.nullable().safeParse(row.name);
      try {
        if (typeof row.phone !== 'string' || !person.success) invalid();
        number = numberFields(row.phone, secret);
      } catch {
        report.errors.push({ row: row.row, message: '手机号或姓名格式无效' });
        continue;
      }
      const added = await insert(
        tx,
        actor,
        number.phoneHmac,
        number.phoneMasked,
        { ...data, name: person.data },
        true,
      );
      if (added) report.added++;
      else report.duplicates++;
    }
    await audit(tx, actor, 'allowlist.batchImport', randomUUID(), {
      added: report.added,
      duplicates: report.duplicates,
      invalid: report.errors.length,
    });
    return report;
  }
  if (!['revoke', 'update', 'unbindWechat', 'rebindPhone'].includes(operation)) invalid();
  const key = parse(z.object(revision), input);
  const before = await locked(tx, 'sys_mp_allowlist', key);
  const uid = (before.bound_user_id ?? before.reserved_user_id) as string | null;
  if (uid) await protectUser(tx, actor, uid, operation !== 'update');
  // Managing a privileged reservation requires authority to delegate its existing roles.
  const previous = await tx.query<{ role_id: string }>(
    'SELECT role_id FROM sys_mp_allowlist_role WHERE allowlist_id=$1 AND deleted_at IS NULL',
    [key.id],
  );
  await grantable(
    tx,
    actor,
    previous.rows.map((r) => r.role_id),
  );
  let result;
  if (operation === 'update') {
    const data = parse(
      z
        .strictObject(presets)
        .partial()
        .extend({ ...revision, active: z.boolean().optional(), sync_user: z.boolean().optional() }),
      input,
    );
    await validatePresets(tx, actor, data.dept_id, data.preset_role_ids);
    checkDates(
      data.valid_from === undefined ? before.valid_from : data.valid_from,
      data.expires_at === undefined ? before.expires_at : data.expires_at,
    );
    if (
      uid === actor.userId &&
      (await superUser(tx, uid)) &&
      (data.active === false ||
        (data.valid_from && Date.parse(data.valid_from) > Date.now()) ||
        (data.expires_at && Date.parse(data.expires_at) <= Date.now()) ||
        (data.sync_user && data.preset_role_ids && !data.preset_role_ids.includes('super_admin')))
    )
      denied();
    const fields = Object.fromEntries(
      Object.entries({
        active: data.active,
        dept_id: data.dept_id,
        preset_name: data.name,
        valid_from: data.valid_from,
        expires_at: data.expires_at,
      }).filter(([, v]) => v !== undefined),
    );
    if (!Object.keys(fields).length && !data.preset_role_ids) invalid();
    result = await change(tx, 'sys_mp_allowlist', key, fields);
    if (data.preset_role_ids)
      await links(tx, 'sys_mp_allowlist_role', 'allowlist_id', 'role_id', key.id, data.preset_role_ids);
    if (uid && data.sync_user) {
      if (data.preset_role_ids)
        await links(tx, 'sys_user_role', 'user_id', 'role_id', uid, data.preset_role_ids);
      if (data.dept_id !== undefined)
        await tx.query('UPDATE sys_user SET dept_id=$1,version=version+1,updated_at=now() WHERE id=$2', [
          data.dept_id,
          uid,
        ]);
    }
  } else if (operation === 'revoke') {
    parse(z.strictObject(revision), input);
    result = await change(tx, 'sys_mp_allowlist', key, { active: false });
  } else {
    const data =
      operation === 'rebindPhone'
        ? parse(z.strictObject({ ...revision, phone }), input)
        : parse(z.strictObject(revision), input);
    const fields: Record<string, unknown> = {};
    if ('phone' in data) {
      const { phoneHmac, phoneMasked } = numberFields(parse(phone, data.phone), secret);
      if (phoneHmac === before.phone_hmac) invalid();
      fields.phone_hmac = phoneHmac;
      fields.phone_masked = phoneMasked;
    } else if (!before.bound_user_id) invalid();
    if (uid) {
      fields.bound_user_id = null;
      fields.reserved_user_id = uid;
      await tx.query(
        "UPDATE sys_user_identity SET deleted_at=now(),updated_at=now(),version=version+1 WHERE user_id=$1 AND provider LIKE 'wechat%' AND deleted_at IS NULL",
        [uid],
      );
      // Keep the user's reservation so the next verified binding preserves historical ownership.
      await tx.query(
        `UPDATE sys_user SET phone_hmac=$1,phone_masked=$2,service_fields=service_fields-'proof',version=version+1,updated_at=now() WHERE id=$3`,
        [fields.phone_hmac ?? before.phone_hmac, fields.phone_masked ?? before.phone_masked, uid],
      );
    }
    result = await change(tx, 'sys_mp_allowlist', key, fields);
  }
  if (uid) await revokeUserSessions(tx, uid);
  await audit(tx, actor, 'allowlist.' + operation, key.id, { phone_masked: before.phone_masked });
  return result;
}
