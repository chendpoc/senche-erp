import { isDeepStrictEqual } from 'node:util';
import { createRequire } from 'node:module';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';

type Fields = Record<string, unknown>;
type RecordWithId = Fields & { id: string };
const dict = z.record(z.string(), z.unknown());
const record = z.object({ id: z.string().min(1) }).catchall(z.unknown());
const phoneHash = z.string().regex(/^[a-f0-9]{64}$/);
const maskedPhone = z.string().regex(/^\d{3}\*{4}\d{4}$/);
const string = z.string().min(1);
const records = (value: unknown) => z.array(record).parse(value);
const object = (value: unknown): Fields => dict.parse(value);
const optionalText = (value: unknown) =>
  value === undefined || value === null || value === '' ? null : string.parse(value);
const require = createRequire(import.meta.url);
const { categoryCatalog } = require('./warehouse/index.ts') as { categoryCatalog(state: Fields): RecordWithId[] };

const columns = {
  sys_user: ['name', 'status', 'phone_hmac', 'phone_masked'],
  sys_user_identity: ['user_id', 'openid', 'provider'],
  sys_mp_allowlist: ['phone_hmac', 'phone_masked', 'active', 'bound_user_id'],
  biz_category: ['name', 'parent_id'],
  biz_shelf: ['name', 'code', 'area', 'deleted_at'],
  biz_sample: [
    'name',
    'code',
    'status',
    'owner_id',
    'category_id',
    'supplier',
    'brand',
    'delivery_mode',
    'deleted_at',
    'extra_data',
  ],
  biz_sample_unit: ['sample_id', 'shelf_id', 'status'],
  biz_sample_attachment: ['sample_id', 'file_id', 'metadata'],
  biz_sample_exception: ['sample_id', 'assignee_id', 'status', 'note'],
  sys_audit_log: ['actor_id', 'action', 'object_id', 'detail'],
} as const;
type Table = keyof typeof columns;
const tables = Object.keys(columns) as Table[];
type Row = { id: string; service_fields: Fields; sort_order: number; version: number } & Fields;
type Store = Record<Table, Map<string, Row>>;
type Payload = Record<string, unknown>;
function emptyRows(): Store {
  return Object.fromEntries(tables.map((table) => [table, new Map<string, Row>()])) as Store;
}
function omit(source: Fields, keys: string[]): Fields {
  return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}
function date(value: unknown): string | null {
  if (!value) return null;
  const input = string.parse(value);
  const local = /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(input);
  const parsed = new Date(local ? input.replace(' ', 'T') + '+08:00' : input);
  if (Number.isNaN(parsed.getTime())) throw new Error('Invalid snapshot timestamp');
  return parsed.toISOString();
}
function conflict(): never {
  throw Object.assign(new Error('Warehouse data changed during the operation'), {
    code: 'CONFLICT_VERSION_MISMATCH',
  });
}

export function encodeCoreRows(payload: Payload, stored?: Store): Store {
  const attachmentIds = new Map<string, string[]>();
  const existing = [...(stored?.biz_sample_attachment.values() ?? [])].sort(
    (a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id),
  );
  for (const item of existing) {
    const file = JSON.stringify([item.sample_id, item.file_id]);
    if (!attachmentIds.has(file)) attachmentIds.set(file, []);
    attachmentIds.get(file)!.push(item.id);
  }
  const result = emptyRows();
  const state = object(payload.state);
  const people = object(payload.people ?? {});
  const members = object(payload.members);
  const phones = object(people.phones ?? {});
  const proofs = object(people.phoneIdentities ?? {});
  const allowed = object(people.phoneAllowlist ?? {});
  function add(table: Table, id: string, fields: Fields, rest: Fields = {}) {
    if (result[table].has(id)) throw new Error('Duplicate snapshot row in ' + table);
    result[table].set(id, { ...fields, service_fields: rest, sort_order: result[table].size, id, version: 0 });
  }
  for (const item of records(state.users)) {
    const hmac = phones[item.id] === undefined ? null : phoneHash.parse(phones[item.id]);
    const allow = hmac && allowed[hmac] ? object(allowed[hmac]) : null;
    add(
      'sys_user',
      item.id,
      {
        name: string.parse(item.name),
        status: z.boolean().parse(item.active) ? 'active' : 'disabled',
        phone_hmac: hmac,
        phone_masked: allow?.maskedPhone ? maskedPhone.parse(allow.maskedPhone) : null,
      },
      {
        attributes: omit(item, ['id', 'active', 'name']),
        ...(proofs[item.id] !== undefined && { proof: proofs[item.id] }),
      },
    );
  }
  for (const uid of [...Object.keys(phones), ...Object.keys(proofs)]) {
    if (!result.sys_user.has(uid)) throw new Error('Missing phone owner');
  }
  for (const [identity, user] of Object.entries(members)) {
    const digest = phoneHash.parse(identity);
    const storedId = [...(stored?.sys_user_identity.values() ?? [])].find(
      (row) => row.provider === 'wechat_openid_sha256' && row.openid === digest,
    )?.id;
    add('sys_user_identity', storedId ?? 'wx-sha256/' + digest, {
      provider: 'wechat_openid_sha256',
      openid: identity,
      user_id: string.parse(user),
    });
  }
  for (const [key, value] of Object.entries(allowed)) {
    const entry = record.parse(value);
    add(
      'sys_mp_allowlist',
      entry.id,
      {
        phone_hmac: phoneHash.parse(key),
        phone_masked: maskedPhone.parse(entry.maskedPhone),
        active: z.boolean().parse(entry.active),
        bound_user_id: optionalText(entry.memberId),
      },
      omit(entry, ['id', 'maskedPhone', 'active', 'memberId']),
    );
  }
  const catalog = categoryCatalog(state);
  const categories =
    state.categoryNodes === undefined
      ? catalog.map((node) => record.parse(omit(node, ['path'])))
      : records(state.categoryNodes);
  for (const item of categories)
    add(
      'biz_category',
      item.id,
      { name: item.name, parent_id: optionalText(item.parentId) },
      { implicit: state.categoryNodes === undefined },
    );
  for (const item of records(state.shelves))
    add(
      'biz_shelf',
      item.id,
      {
        name: item.name,
        code: item.code,
        area: item.area ?? null,
        deleted_at:
          item.deleted === true
            ? (stored?.biz_shelf.get(item.id)?.deleted_at ?? date(item.deletedAt) ?? new Date().toISOString())
            : null,
      },
      omit(item, ['id', 'name', 'code', 'area']),
    );
  for (const item of records(state.samples)) {
    const fixed = [
      'code',
      'name',
      'status',
      'ownerId',
      'categoryId',
      'supplier',
      'brand',
      'deliveryMode',
    ] as const;
    const extra = omit(item, ['id', ...fixed, 'images', 'imageKinds', 'deletedAt']);
    const imageKinds = item.imageKinds === undefined ? undefined : z.array(z.string()).parse(item.imageKinds);
    const images = z.array(z.string().min(1)).parse(item.images ?? []);
    if (imageKinds && imageKinds.length !== images.length) throw new Error('Mismatched image metadata');
    add(
      'biz_sample',
      item.id,
      {
        code: item.code,
        name: item.name,
        status: item.status,
        owner_id: optionalText(item.ownerId),
        category_id: optionalText(item.categoryId),
        supplier: item.supplier ?? null,
        brand: item.brand ?? null,
        delivery_mode: item.deliveryMode ?? null,
        deleted_at:
          item.deleted === true
            ? (stored?.biz_sample.get(item.id)?.deleted_at ??
              date(item.deletedAt ?? item.updatedAt ?? item.createdAt) ??
              new Date().toISOString())
            : null,
        extra_data: extra,
      },
      {
        empty: fixed.filter((k) => item[k] === '' || item[k] === null).map((k) => [k, item[k]]),
        images: item.images !== undefined,
        imageKinds: imageKinds !== undefined,
        ...(item.deletedAt !== undefined && { deletedAt: item.deletedAt }),
      },
    );
    images.forEach((file, index) => {
      const key = JSON.stringify([item.id, file]);
      const id = attachmentIds.get(key)?.shift() ?? JSON.stringify([item.id, file, index]);
      const metadata = object(stored?.biz_sample_attachment.get(id)?.metadata ?? {});
      add('biz_sample_attachment', id, {
        sample_id: item.id,
        file_id: file,
        metadata: { ...metadata, index, ...(imageKinds && { kind: imageKinds[index] }) },
      });
    });
  }
  for (const item of records(state.units))
    add(
      'biz_sample_unit',
      item.id,
      { sample_id: item.sampleId, shelf_id: optionalText(item.shelfId), status: item.status },
      {
        attributes: omit(item, ['id', 'sampleId', 'shelfId', 'status']),
        ...(item.shelfId === '' && { emptyShelf: true }),
      },
    );
  for (const item of records(state.exceptions))
    add(
      'biz_sample_exception',
      item.id,
      {
        sample_id: optionalText(item.sampleId),
        assignee_id: optionalText(item.assigneeId),
        status: item.status,
        note: item.note ?? null,
      },
      {
        attributes: omit(item, ['id', 'sampleId', 'assigneeId', 'status', 'note']),
        ...(item.sampleId === '' && { emptySample: true }),
      },
    );
  for (const item of records(state.logs))
    add(
      'sys_audit_log',
      item.id,
      {
        actor_id: item.actorId === 'cloud-operations' ? null : optionalText(item.actorId),
        action: item.action,
        object_id: optionalText(item.objectId),
        detail: item.detail === undefined ? {} : { value: item.detail },
      },
      {
        attributes: omit(item, ['id', 'actorId', 'action', 'objectId', 'detail']),
        ...(item.detail === undefined && { missingDetail: true }),
        ...(item.actorId === 'cloud-operations' && { externalActor: 'cloud-operations' }),
        ...(item.objectId === '' && { emptyObject: true }),
      },
    );
  return result;
}

function decode(rows: Store): Payload {
  const data = (table: Table) =>
    [...rows[table].values()].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  const members: Fields = Object.fromEntries(
    data('sys_user_identity')
      .filter((r) => r.provider === 'wechat_openid_sha256')
      .map((r) => [r.openid, r.user_id]),
  );
  const phones: Fields = {},
    phoneIdentities: Fields = {},
    phoneAllowlist: Fields = {};
  const users = data('sys_user').map((r) => {
    if (r.phone_hmac) phones[r.id] = r.phone_hmac;
    if (r.service_fields.proof) phoneIdentities[r.id] = r.service_fields.proof;
    return {
      ...object(r.service_fields.attributes ?? {}),
      id: r.id,
      name: r.name,
      active: r.status === 'active' && !r.deleted_at,
    };
  });
  for (const r of data('sys_mp_allowlist'))
    phoneAllowlist[String(r.phone_hmac)] = {
      ...r.service_fields,
      id: r.id,
      maskedPhone: r.phone_masked,
      active: r.active,
      ...(r.bound_user_id !== null && { memberId: r.bound_user_id }),
    };
  const categories = data('biz_category');
  const state: Fields = {
    users,
    ...(categories.some((r) => !r.service_fields.implicit) && {
      categoryNodes: categories.map((r) => ({ id: r.id, name: r.name, parentId: r.parent_id ?? '' })),
    }),
  };
  state.shelves = data('biz_shelf').map((r) => ({
    ...r.service_fields,
    id: r.id,
    name: r.name,
    code: r.code,
    ...(r.area !== null && { area: r.area }),
    ...(Boolean(r.deleted_at) && { deleted: true }),
  }));
  const attachments = new Map<string, Row[]>();
  for (const r of data('biz_sample_attachment')) {
    const key = String(r.sample_id);
    if (!attachments.has(key)) attachments.set(key, []);
    attachments.get(key)!.push(r);
  }
  state.samples = data('biz_sample').map((r) => {
    const f = r.service_fields;
    const sample: Fields = { ...object(r.extra_data), id: r.id, code: r.code, name: r.name, status: r.warehouse_status ?? r.status };
    for (const [key, column] of Object.entries({
      ownerId: 'owner_id',
      categoryId: 'category_id',
      supplier: 'supplier',
      brand: 'brand',
      deliveryMode: 'delivery_mode',
    })) {
      if (r[column] !== null) sample[key] = r[column];
    }
    for (const [key, value] of z.array(z.tuple([z.string(), z.unknown()])).parse(f.empty ?? [])) {
      if (!(key in sample)) sample[key] = value;
    }
    if (f.deletedAt !== undefined) sample.deletedAt = f.deletedAt;
    if (r.deleted_at) sample.deleted = true;
    const files = attachments.get(r.id) ?? [];
    if (f.images || files.length) sample.images = files.map((v) => v.file_id);
    if (f.imageKinds) sample.imageKinds = files.map((v) => object(v.metadata).kind);
    return sample;
  });
  state.units = data('biz_sample_unit').map((r) => ({
    ...object(r.service_fields.attributes ?? {}),
    id: r.id,
    sampleId: r.sample_id,
    status: r.status,
    ...(r.shelf_id || r.service_fields.emptyShelf ? { shelfId: r.shelf_id ?? '' } : {}),
  }));
  state.exceptions = data('biz_sample_exception').map((r) => ({
    ...object(r.service_fields.attributes ?? {}),
    id: r.id,
    status: r.status,
    ...(r.sample_id || r.service_fields.emptySample ? { sampleId: r.sample_id ?? '' } : {}),
    ...(r.assignee_id !== null && { assigneeId: r.assignee_id }),
    ...(r.note !== null && { note: r.note }),
  }));
  state.logs = data('sys_audit_log').map((r) => ({
    ...object(r.service_fields.attributes ?? {}),
    id: r.id,
    action: r.action,
    ...(r.actor_id !== null && { actorId: r.actor_id }),
    ...(r.service_fields.externalActor === 'cloud-operations' && { actorId: 'cloud-operations' }),
    ...(r.object_id || r.service_fields.emptyObject ? { objectId: r.object_id ?? '' } : {}),
    ...(!r.service_fields.missingDetail && {
      detail:
        typeof r.detail === 'object' && r.detail !== null && 'value' in r.detail ? r.detail.value : r.detail,
    }),
  }));
  const people: Fields = {};
  if (Object.keys(phones).length) people.phones = phones;
  if (Object.keys(phoneIdentities).length) people.phoneIdentities = phoneIdentities;
  if (Object.keys(phoneAllowlist).length) people.phoneAllowlist = phoneAllowlist;
  return { members, state, ...(Object.keys(people).length && { people }) };
}

function visibility(table: Table) {
  if (table === 'sys_user') return "NOT (id='system-bootstrap' AND status='disabled' AND service_fields='{}')";
  if (table === 'sys_user_identity') return "provider='wechat_openid_sha256' AND deleted_at IS NULL";
  // Users, shelves and samples can be referenced by historical business records.
  if (table === 'biz_shelf' || table === 'biz_sample') return 'true';
  return 'deleted_at IS NULL';
}

export interface CoreScope {
  sampleId?: string;
  sampleIds?: string[];
  identity: string;
  extraUserIds?: string[];
}

export async function readCore(tx: TransactionContext, scope?: CoreScope) {
  const rows = emptyRows();
  async function load(table: Table, predicate = 'true', params: unknown[] = []) {
    const fields = Array.from(
      new Set(['id', 'version', 'sort_order', 'service_fields', 'deleted_at', ...columns[table]]),
    );
    if(table==='biz_sample')fields.push('warehouse_status');
    const sql =
      'SELECT ' +
      fields.join(',') +
      ' FROM ' +
      table +
      ' WHERE ' +
      visibility(table) +
      ' AND (' +
      predicate +
      ')';
    const result = await tx.query<Row>(sql, params);
    for (const row of result.rows) {
      if (row.deleted_at instanceof Date) row.deleted_at = row.deleted_at.toISOString();
      rows[table].set(row.id, row);
    }
  }
  if (!scope) {
    for (const table of tables) await load(table);
  } else {
    const sample = [scope.sampleIds ?? [scope.sampleId]];
    await load('biz_sample', 'id=ANY($1::text[])', sample);
    await load('biz_sample_unit', 'sample_id=ANY($1::text[])', sample);
    await load('biz_sample_attachment', 'sample_id=ANY($1::text[])', sample);
    await load('biz_sample_exception', 'sample_id=ANY($1::text[])', sample);
    await load('sys_audit_log', "service_fields #>> '{attributes,sampleId}'=ANY($1::text[]) OR object_id=ANY($1::text[])", sample);
    await load('sys_user_identity', 'openid=$1', [scope.identity]);
    const userIds = new Set(scope.extraUserIds ?? []);
    function refer(value: unknown) {
      if (typeof value === 'string' && value) userIds.add(value);
    }
    for (const row of rows.sys_user_identity.values()) refer(row.user_id);
    for (const row of rows.sys_audit_log.values()) refer(row.actor_id);
    for (const row of rows.biz_sample_exception.values()) refer(row.assignee_id);
    for (const row of rows.biz_sample.values()) {
      refer(row.owner_id);
      const extra = object(row.extra_data);
      for (const name of ['submitterId', 'deletedBy', 'receivedBy', 'receiverId']) refer(extra[name]);
      const workflow = object(extra.onsiteWorkflow ?? {});
      for (const name of ['receipt', 'stock']) refer(object(workflow[name] ?? {}).actorId);
    }
    await load(
      'sys_user',
      `id=ANY($1::text[]) OR id=(
      SELECT id FROM sys_user WHERE deleted_at IS NULL AND status='active'
      AND service_fields #>> '{attributes,role}'='admin' ORDER BY sort_order,id LIMIT 1)`,
      [[...userIds]],
    );
    const phones = [...rows.sys_user.values()].map((row) => row.phone_hmac).filter(Boolean);
    await load('sys_mp_allowlist', 'phone_hmac=ANY($1::text[])', [phones]);
    await load('biz_category');
    await load('biz_shelf');
  }
  return { rows, payload: decode(rows) };
}
export function decodeCoreRows(input: Record<string, Row[]>) {
  const rows = emptyRows();
  for (const table of tables) {
    for (const row of input[table]) rows[table].set(row.id,row);
  }
  return {rows,payload:decode(rows)};
}
export type CoreRead = Awaited<ReturnType<typeof readCore>>;
// Preserve existing rank values for ordered inserts (notably samples and audit events prepended by the handler).
function ranks(previous: Map<string, Row>, next: Map<string, Row>) {
  const items = [...next.values()];
  const anchors = items
    .map((row, i) => ({ i, rank: previous.get(row.id)?.sort_order }))
    .filter((a): a is { i: number; rank: number } => a.rank !== undefined);
  if (anchors.some((a, i) => i > 0 && a.rank <= anchors[i - 1].rank) || !anchors.length) return;
  let start = -1;
  let left = anchors[0].rank - anchors[0].i - 1;
  for (const { i, rank } of [
    ...anchors,
    { i: items.length, rank: anchors.at(-1)!.rank + items.length - anchors.at(-1)!.i },
  ]) {
    for (let j = start + 1; j < i; j++)
      items[j].sort_order = left + ((rank - left) * (j - start)) / (i - start);
    if (i < items.length) items[i].sort_order = rank;
    start = i;
    left = rank;
  }
  if (items.some((r, i) => i > 0 && items[i - 1].sort_order >= r.sort_order))
    items.forEach((r, i) => {
      r.sort_order = i;
    });
}

export async function writeCore(
  tx: TransactionContext,
  before: CoreRead,
  payload: Payload,
  options: { provisionBootstrap?: boolean } = {},
) {
  const next = encodeCoreRows(payload, before.rows);
  // Compare against the service's read projection. A write to another aggregate
  // must not normalize repository-owned fields that this command never observed.
  const previous = encodeCoreRows(before.payload, before.rows);
  for (const table of tables) {
    const fields = [...columns[table], 'service_fields', 'sort_order'];
    ranks(before.rows[table], next[table]);
    for (const row of next[table].values()) {
      const old = before.rows[table].get(row.id);
      const observed = previous[table].get(row.id);
      const changed = old
        ? fields.filter((key) => {
            const baseline = key === 'sort_order' ? old : (observed ?? old);
            return !isDeepStrictEqual(row[key], baseline[key]);
          })
        : fields;
      if (!changed.length) continue;
      if (table === 'sys_user' && old?.deleted_at) throw new Error('Archived member cannot be updated');
      const values = changed.map((k) =>
        ['metadata', 'detail', 'extra_data', 'service_fields'].includes(k) ? JSON.stringify(row[k]) : row[k],
      );
      const bootstrap = table === 'sys_user' && row.id === 'system-bootstrap' && !old;
      if (bootstrap && !options.provisionBootstrap)
        throw new Error('Cannot import reserved bootstrap identity');
      if (old || bootstrap) {
        const condition = old
          ? ' AND version=$' + (values.length + 2)
          : " AND status='disabled' AND service_fields='{}' AND version=1";
        const result = await tx.query(
          'UPDATE ' +
            table +
            ' SET ' +
            changed.map((k, i) => k + '=$' + (i + 1)).join(',') +
            ',version=version+1,updated_at=now() WHERE id=$' +
            (values.length + 1) +
            condition,
          [...values, row.id, ...(old ? [old.version] : [])],
        );
        if (result.rowCount !== 1) conflict();
      } else {
        const result = await tx.query(
          'INSERT INTO ' +
            table +
            ' (id,' +
            fields.join(',') +
            ') VALUES (' +
            [row.id, ...values].map((_, i) => '$' + (i + 1)).join(',') +
            ') ON CONFLICT DO NOTHING',
          [row.id, ...values],
        );
        if (result.rowCount !== 1) conflict();
      }
    }
  }
  for (const table of [...tables].reverse()) {
    for (const row of before.rows[table].values()) {
      if (previous[table].has(row.id) && !next[table].has(row.id)) {
        const result = await tx.query('DELETE FROM ' + table + ' WHERE id=$1 AND version=$2', [
          row.id,
          row.version,
        ]);
        if (result.rowCount !== 1) conflict();
      }
    }
  }
}

export function summarizeCore(state: CoreRead) {
  return Object.fromEntries(tables.map((table) => [table, state.rows[table].size]));
}
