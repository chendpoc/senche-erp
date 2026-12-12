import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { TransactionContext } from './database.ts';
import { readCore, summarizeCore, writeCore } from './snapshot-codec.ts';
import { readWarehouseFragments, writeWarehouseFragments } from './gateway-fragments.ts';

const require = createRequire(import.meta.url);
const { validateState } = require('./warehouse/index.ts') as { validateState(state: unknown): unknown };
const fields = z.record(z.string(), z.unknown());
const main = z.object({ revision: z.number().int().nonnegative(), payload: z.union([z.string(), fields]) });
const bundle = z
  .object({
    main,
    trackingQuota: z.object({ revision: z.number().int().positive(), quota: fields }).optional(),
  })
  .strict();

function businessFields(input: Record<string, unknown>) {
  const source = structuredClone(input);
  const state = fields.parse(source.state);
  delete state.userId; // Per-request actor, reconstructed from the authenticated principal.
  source.state = state;
  return JSON.parse(JSON.stringify(source)) as Record<string, unknown>;
}
function assertEqual(a: unknown, b: unknown, field: string) {
  if (!isDeepStrictEqual(a, b)) throw new Error('Snapshot verification failed: ' + field);
}
const digestSet = (values: unknown[]) =>
  createHash('sha256')
    .update(JSON.stringify([...values].sort()))
    .digest('hex');

export async function importSnapshot(tx: TransactionContext, raw: unknown, dryRun = false) {
  const source = fields.parse(raw);
  const { main: document, trackingQuota } = bundle.parse('main' in source ? source : { main: source });
  const payload = fields.parse(
    typeof document.payload === 'string' ? JSON.parse(document.payload) : document.payload,
  );
  validateState(payload.state);
  const state = fields.parse(payload.state);
  // Hold off concurrent gateway/repository writes for the verification window.
  await tx.query(
    'LOCK TABLE sys_user, sys_user_identity, sys_mp_allowlist, biz_category, biz_shelf, biz_sample, biz_sample_unit, biz_sample_attachment, biz_sample_exception, sys_audit_log, gateway_warehouse_fragment, gateway_tracking_quota IN SHARE ROW EXCLUSIVE MODE',
  );
  const before = await readCore(tx);
  const fragments = await readWarehouseFragments(tx);
  const readPayload = (core: typeof before, rest: typeof fragments) => {
    const people = { ...fields.parse(rest.payload.people ?? {}), ...fields.parse(core.payload.people ?? {}) };
    return {
      ...rest.payload,
      ...core.payload,
      state: { ...fields.parse(rest.payload.state ?? {}), ...fields.parse(core.payload.state) },
      ...(Object.keys(people).length > 0 && { people }),
    };
  };
  const normalize = (source: Record<string, unknown>) => {
    const value = businessFields(source);
    if (value.people) {
      const people = fields.parse(value.people);
      for (const key of ['phones', 'phoneIdentities', 'phoneAllowlist']) {
        if (key in people && !Object.keys(fields.parse(people[key])).length) delete people[key];
      }
      if (Object.keys(people).length) value.people = people;
      else delete value.people;
    }
    return value;
  };
  const expected = normalize(payload);
  const existing = fragments.rows.size > 0 || Object.values(summarizeCore(before)).some((n) => n > 0);
  if (existing)
    assertEqual(normalize(readPayload(before, fragments)), expected, 'target already contains other data');
  const quota = await tx.query<{ version: number; quota: unknown }>(
    'SELECT version,quota FROM gateway_tracking_quota WHERE id=$1',
    ['trackingQuota'],
  );
  if (quota.rowCount)
    assertEqual(
      quota.rows[0],
      trackingQuota && { version: trackingQuota.revision, quota: trackingQuota.quota },
      'tracking quota',
    );
  await tx.query('SAVEPOINT fixture_import');
  try {
    await writeCore(tx, before, payload);
    await writeWarehouseFragments(tx, fragments, payload);
    if (trackingQuota && !quota.rowCount)
      await tx.query('INSERT INTO gateway_tracking_quota (id,version,quota) VALUES ($1,$2,$3)', [
        'trackingQuota',
        trackingQuota.revision,
        JSON.stringify(trackingQuota.quota),
      ]);
    await tx.query('SET CONSTRAINTS ALL IMMEDIATE');
    const after = await readCore(tx);
    const nextFragments = await readWarehouseFragments(tx);
    assertEqual(normalize(readPayload(after, nextFragments)), expected, 'warehouse fields');
    const verifiedQuota = await tx.query('SELECT version,quota FROM gateway_tracking_quota WHERE id=$1', [
      'trackingQuota',
    ]);
    assertEqual(
      verifiedQuota.rows,
      trackingQuota ? [{ version: trackingQuota.revision, quota: trackingQuota.quota }] : [],
      'tracking quota',
    );
    const rawCodes = z
      .array(fields)
      .parse(state.samples)
      .map((v) => v.code);
    const expectedHashes = Object.keys(fields.parse(fields.parse(payload.people ?? {}).phoneAllowlist ?? {}));
    const sampleCodesDigest = digestSet([...after.rows.biz_sample.values()].map((v) => v.code));
    const allowlistDigest = digestSet([...after.rows.sys_mp_allowlist.values()].map((v) => v.phone_hmac));
    assertEqual(sampleCodesDigest, digestSet(rawCodes), 'sample codes');
    assertEqual(allowlistDigest, digestSet(expectedHashes), 'allowlist hashes');
    const result = {
      dryRun,
      sourceRevision: document.revision,
      verified: true,
      rows: {
        ...summarizeCore(after),
        gateway_warehouse_fragment: nextFragments.rows.size,
        gateway_tracking_quota: verifiedQuota.rows.length,
      },
      checks: {
        sampleCodesDigest,
        allowlistDigest,
        categoryTree: true,
        shelfFields: true,
        warehouseFields: true,
      },
    };
    if (dryRun) await tx.query('ROLLBACK TO SAVEPOINT fixture_import');
    await tx.query('RELEASE SAVEPOINT fixture_import');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK TO SAVEPOINT fixture_import');
    await tx.query('RELEASE SAVEPOINT fixture_import');
    throw error;
  }
}
