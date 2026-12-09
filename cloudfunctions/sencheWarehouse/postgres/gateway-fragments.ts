import { isDeepStrictEqual } from 'node:util';
import type { TransactionContext } from './database.mts';

type ObjectValue = Record<string, unknown>;
type Fragment = { path: string; entry: string; body: unknown; position: number; version: number };
type Fragments = Map<string, Fragment>;
const bucketKeys = {
  root: new Set(['members', 'state', 'people']),
  state: new Set(['users', 'shelves', 'categoryNodes', 'samples', 'units', 'exceptions', 'logs', 'userId']),
  people: new Set(['phoneAllowlist', 'phones', 'phoneIdentities']),
};
const dict = (value: unknown): ObjectValue => {
  if (typeof value !== 'object' || !value || Array.isArray(value))
    throw new Error('Invalid warehouse object');
  return value as ObjectValue;
};
const id = (path: string, entry: string) => JSON.stringify([path, entry]);
const fieldPath = (group: string, name: string) => JSON.stringify([group, name]);
function asRows(payload: ObjectValue) {
  const rows: Fragments = new Map();
  function add(path: string, entry: string, body: unknown, position = 0) {
    const key = id(path, entry);
    if (rows.has(key)) throw new Error('Duplicate warehouse record');
    rows.set(key, { path, entry, body, position, version: 0 });
  }
  for (const group of ['root', 'state', 'people'] as const) {
    const obj = group === 'root' ? payload : dict(payload[group] ?? {});
    for (const [name, value] of Object.entries(obj)) {
      if (bucketKeys[group].has(name)) {
        const emptyCatalog =
          group === 'state' && name === 'categoryNodes' && Array.isArray(value) && !value.length;
        const emptyMap =
          (group === 'people' || (group === 'root' && name === 'people')) &&
          value &&
          !Array.isArray(value) &&
          typeof value === 'object' &&
          !Object.keys(value).length;
        if (emptyCatalog || emptyMap) add(fieldPath(group, name), '', { kind: 'value', value });
        continue;
      }
      const path = fieldPath(group, name);
      if (Array.isArray(value)) {
        const ids = value.map((v, index) => String(dict(v).id ?? index));
        add(path, '', { kind: 'array', ids });
        value.forEach((v, n) => add(path, '/' + ids[n], v, n));
      } else if (value && typeof value === 'object') {
        add(path, '', { kind: 'map' });
        for (const [key, item] of Object.entries(value)) add(path, '/' + key, item);
      } else add(path, '', { kind: 'value', value });
    }
  }
  return rows;
}
export async function readWarehouseFragments(tx: TransactionContext) {
  const { rows: data } = await tx.query<Fragment>(
    'SELECT path,entry,body,position,version FROM gateway_warehouse_fragment ORDER BY path, entry',
  );
  return decodeWarehouseFragments(data);
}
export function decodeWarehouseFragments(data: Fragment[]) {
  const rows: Fragments = new Map();
  for (const row of data) rows.set(id(row.path, row.entry), row);
  const payload: ObjectValue = Object.create(null);
  for (const row of data) {
    if (row.entry !== '') continue;
    const [group, name]: [string, string] = JSON.parse(row.path);
    const obj = group === 'root' ? payload : dict((payload[group] ??= Object.create(null)));
    const descriptor = dict(row.body);
    if (descriptor.kind === 'value') obj[name] = descriptor.value;
    else if (descriptor.kind === 'map') obj[name] = Object.create(null);
    else if (descriptor.kind === 'array' && Array.isArray(descriptor.ids)) {
      obj[name] = descriptor.ids.map((key: string) => {
        const item = rows.get(id(row.path, '/' + key));
        if (!item) throw new Error('Missing warehouse record');
        return item.body;
      });
    } else throw new Error('Invalid warehouse record');
  }
  for (const row of data) {
    if (!row.entry) continue;
    const [group, name]: [string, string] = JSON.parse(row.path);
    const obj = group === 'root' ? payload : dict(payload[group]);
    if (!Array.isArray(obj[name])) dict(obj[name])[row.entry.slice(1)] = row.body;
  }
  return { rows, payload };
}

export async function writeWarehouseFragments(
  tx: TransactionContext,
  before: Awaited<ReturnType<typeof readWarehouseFragments>>,
  after: ObjectValue,
  scoped = false,
) {
  const next = asRows(after);
  for (const key of new Set([...before.rows.keys(), ...next.keys()])) {
    const old = before.rows.get(key);
    const row = next.get(key);
    if (old && row && (scoped || old.position === row.position) && isDeepStrictEqual(old.body, row.body))
      continue;
    if (scoped && row && old && !row.entry && dict(row.body).kind === 'array') {
      const header = await tx.query(
        `SELECT body FROM gateway_warehouse_fragment WHERE path=$1 AND entry='' AND version=$2 FOR UPDATE`,
        [row.path, old.version],
      );
      if (!header.rowCount)
        throw Object.assign(new Error('Warehouse record changed'), { code: 'CONFLICT_VERSION_MISMATCH' });
      const previous = new Set(dict(old.body).ids as string[]);
      const current = header.rows[0].body.ids as string[];
      const desired = dict(row.body).ids as string[];
      const kept = new Set(desired);
      row.body = {
        kind: 'array',
        ids: [
          ...current.filter((k) => !previous.has(k) || kept.has(k)),
          ...desired.filter((k) => !previous.has(k)),
        ],
      };
    }
    let updated;
    if (!row && old) {
      updated = await tx.query(
        'DELETE FROM gateway_warehouse_fragment WHERE path=$1 AND entry=$2 AND version=$3',
        [old.path, old.entry, old.version],
      );
    } else if (row && old) {
      updated = await tx.query(
        'UPDATE gateway_warehouse_fragment SET body=$1, position=$5, version=version+1 WHERE path=$2 AND entry=$3 AND version=$4',
        [JSON.stringify(row.body), row.path, row.entry, old.version, row.position],
      );
    } else if (row) {
      updated = await tx.query(
        'INSERT INTO gateway_warehouse_fragment (path,entry,body,position) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
        [row.path, row.entry, JSON.stringify(row.body), row.position],
      );
    }
    if (updated?.rowCount !== 1)
      throw Object.assign(new Error('Warehouse record changed'), { code: 'CONFLICT_VERSION_MISMATCH' });
  }
}

type SampleScope = { sampleId: string; sample: ObjectValue; webKey?: string; parcelIds: string[] };
// A detail view needs only the referenced type, transport records, and target's receipts.
// Preserve the business ordering of receipt and arrival histories within this sample.
export async function readSampleFragments(tx: TransactionContext, scope: SampleScope) {
  const { sampleId, sample, webKey, parcelIds } = scope;
  const params = [sampleId, String(sample.typeId ?? ''), webKey ?? '', parcelIds];
  const { rows } = await tx.query<Fragment>(
    `
    SELECT f.* FROM gateway_warehouse_fragment f
    WHERE (f.path IN ('["state","version"]','["state","sensitiveLocked"]','["state","presentationMode"]') AND f.entry='')
       OR (f.path='["root","webAccess"]' AND f.entry='/' || $3)
       OR (f.path='["root","sampleQrTokens"]' AND f.entry='/' || $1)
       OR (f.path='["state","types"]' AND f.entry='/' || $2)
       OR (f.path IN ('["state","arrivals"]','["state","receipts"]') AND f.entry<>'' AND f.body->>'sampleId'=$1)
       OR (f.path='["state","parcels"]' AND (substring(f.entry from 2)=ANY($4::text[])
         OR f.entry IN (SELECT '/' || (a.body->>'parcelId') FROM gateway_warehouse_fragment a
            WHERE a.path='["state","arrivals"]' AND a.entry<>'' AND a.body->>'sampleId'=$1)))
    ORDER BY f.path, f.position, f.entry`,
    params,
  );
  return decodeSampleFragments(rows);
}
export function decodeSampleFragments(rows: Fragment[]) {
  const state: ObjectValue = {
    version: 1.4,
    sequence: 0,
    logSequence: 0,
    commands: {},
    types: [],
    arrivals: [],
    parcels: [],
    receipts: [],
  };
  const payload: ObjectValue = { state, sampleQrTokens: {}, webAccess: {} };
  const indexed: Fragments = new Map();
  for (const row of rows) {
    indexed.set(id(row.path, row.entry), row);
    const [group, name]: [string, string] = JSON.parse(row.path);
    if (!row.entry) state[name] = dict(row.body).value;
    else if (group === 'root') dict(payload[name])[row.entry.slice(1)] = row.body;
    else (state[name] as unknown[]).push(row.body);
  }
  return { rows: indexed, payload };
}

export type WarehouseScope = {
  sampleIds: string[];
  typeIds: string[];
  parcelIds: string[];
  actorId: string;
  identity: string;
};
// Return the original header version with only the caller's children. Header updates reconcile
// against the unprojected header under its version lock so other users' rows survive a write.
export async function readScopedFragments(tx: TransactionContext, scope: WarehouseScope) {
  const { rows } = await tx.query<Fragment>(
    `
    SELECT path,entry,body,position,version FROM gateway_warehouse_fragment f
    WHERE (entry='' AND path IN ('["state","sequence"]','["state","logSequence"]','["state","version"]',
      '["state","sensitiveLocked"]','["state","presentationMode"]','["state","categoryNodes"]'))
      OR (path IN ('["state","numberPrefixes"]','["root","onsiteRelease"]'))
      OR (path IN ('["state","types"]','["state","parcels"]','["state","receipts"]','["state","arrivals"]',
        '["state","commands"]','["root","detailReceipts"]','["root","createRequests"]','["root","sampleQrTokens"]')
        AND (entry='' OR
          (path='["state","types"]' AND (substring(entry from 2)=ANY($2::text[]) OR body->>'ownerId'=$4 OR body->>'visibility'='public')) OR
          (path='["state","parcels"]' AND (substring(entry from 2)=ANY($3::text[]) OR entry IN (
            SELECT '/' || (a.body->>'parcelId') FROM gateway_warehouse_fragment a WHERE
            a.path='["state","arrivals"]' AND a.entry<>'' AND a.body->>'sampleId'=ANY($1::text[])))) OR
          (path IN ('["state","arrivals"]','["state","receipts"]') AND body->>'sampleId'=ANY($1::text[])) OR
          (path='["state","commands"]' AND starts_with(entry,'/' || $4 || ':') AND
            NOT EXISTS(SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(body->'result')='array' THEN body->'result' ELSE '[]' END) item
              WHERE NOT coalesce(item->>'id'=ANY($1::text[]),false))) OR
          (path='["root","createRequests"]' AND starts_with(entry,'/' || $4 || ':') AND (body->>'id' IS NULL OR body->>'id'=ANY($1::text[]))) OR
          (path='["root","detailReceipts"]' AND starts_with(entry,'/' || $5 || ':')) OR
          (path='["root","sampleQrTokens"]' AND substring(entry from 2)=ANY($1::text[]))))
    ORDER BY path,position,entry`,
    [scope.sampleIds, scope.typeIds, scope.parcelIds, scope.actorId, scope.identity],
  );
  return decodeScopedFragments(rows);
}
export function decodeScopedFragments(rows: Fragment[]) {
  const result = new Map<string, Fragment>();
  const payload: ObjectValue = Object.create(null);
  for (const item of rows) {
    const [group, name]: [string, string] = JSON.parse(item.path);
    const obj = group === 'root' ? payload : dict((payload[group] ??= Object.create(null)));
    if (!item.entry) {
      const desc = dict(item.body);
      if (desc.kind === 'map') obj[name] = Object.create(null);
      if (desc.kind === 'value') obj[name] = desc.value;
      if (desc.kind === 'array') {
        const ids: string[] = [];
        obj[name] = [];
        item.body = { kind: 'array', ids };
      }
      result.set(id(item.path, item.entry), item);
    }
  }
  for (const item of rows) {
    if (!item.entry) continue;
    const [group, name]: [string, string] = JSON.parse(item.path);
    const obj = group === 'root' ? payload : dict(payload[group]);
    const key = item.entry.slice(1);
    if (Array.isArray(obj[name])) {
      const header = dict(result.get(id(item.path, ''))!.body);
      (header.ids as string[]).push(key);
      (obj[name] as unknown[]).push(item.body);
    } else dict(obj[name])[key] = item.body;
    result.set(id(item.path, item.entry), item);
  }
  return { payload, rows: result };
}
