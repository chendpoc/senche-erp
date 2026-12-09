import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { readCore, writeCore } from '../cloudfunctions/sencheWarehouse/postgres/snapshot-codec.mts';
import { createRequire } from 'node:module';
import { importSnapshot } from '../cloudfunctions/sencheWarehouse/postgres/snapshot.mts';

function fixture() {
  const identity = createHash('sha256').update('wx-fixture').digest('hex');
  const phone = createHmac('sha256', 'test fixture only').update('13800000000').digest('hex');
  const payload = {
    members: { [identity]: 'buyer-admin' },
    createRequests: { 'request-1': { status: 'ok' } },
    people: {
      phones: { 'buyer-admin': phone },
      phoneIdentities: { 'buyer-admin': { verified: true, identity } },
      phoneAllowlist: {
        [phone]: { id: 'allow-1', maskedPhone: '138****0000', role: 'buyer', active: true, name: 'Fixture' },
      },
    },
    state: {
      version: 1.4,
      sequence: 104,
      logSequence: 1,
      userId: 'buyer-admin',
      users: [{ id: 'buyer-admin', name: 'Buyer', role: 'admin', active: true, sampleExport: false }],
      shelves: [{ id: 'shelf-1', name: 'A-01', area: 'Warehouse', code: 'S1' }],
      categoryNodes: [
        { id: 'child', parentId: 'root-1', name: 'Cup' },
        { id: 'root-1', parentId: '', name: 'Goods' },
      ],
      types: [{ id: 'type-1', name: 'Cup', code: 'T1', nextUnit: 1 }],
      samples: [
        {
          id: 'sample-1',
          name: 'Cup',
          code: 'SAMPLE-1',
          status: 'onsite',
          ownerId: 'buyer-admin',
          submitterId: 'buyer-admin',
          typeId: 'type-1',
          categoryId: 'child',
          category: ['Goods', 'Cup'],
          quantity: 1,
          deliveryMode: 'onsite',
          settled: false,
          brand: 'Brand',
          supplier: 'Supplier',
          images: ['cloud://fixture/test'],
          imageKinds: ['样品实拍'],
        },
      ],
      units: [
        {
          id: 'unit-1',
          sampleId: 'sample-1',
          shelfId: 'shelf-1',
          code: 'T1-00001',
          typeId: 'type-1',
          status: 'stored',
        },
      ],
      receipts: [],
      parcels: [],
      commands: {},
      exceptions: [],
      logs: [{ id: 'log-1', actorId: 'buyer-admin', action: '创建样品', detail: 'Fixture' }],
    },
  };
  return {
    main: { _id: 'main', revision: 5, payload: JSON.stringify(payload) },
    trackingQuota: { revision: 2, quota: { occupied: 1 } },
  };
}

test(
  'fixture import verifies all fields, rolls back dry-run and preserves versions on replay',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const pool = createPool({ DATABASE_URL: process.env.PG_TEST_URL });
    const rollback = new Error('roll back isolated fixture schema');
    try {
      await assert.rejects(
        transaction(pool, async (tx) => {
          const schema = 'fixture_' + randomUUID().replaceAll('-', '');
          await tx.query('CREATE SCHEMA ' + schema);
          await tx.query('SET LOCAL search_path TO ' + schema + ', pg_catalog');
          const directory = new URL('../cloudfunctions/sencheWarehouse/postgres/sql/', import.meta.url);
          for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort())
            await tx.query(await readFile(new URL(file, directory), 'utf8'));
          const source = fixture();
          const preview = await importSnapshot(tx, source, true);
          assert.equal(preview.verified, true);
          assert.equal((await tx.query('SELECT * FROM biz_sample')).rowCount, 0);
          const report = await importSnapshot(tx, source);
          assert.equal(report.rows.biz_sample, 1);
          assert.equal(report.rows.sys_user_identity, 1);
          assert.equal(report.rows.biz_sample_attachment, 1);
          assert.equal(report.rows.biz_sample_unit, 1);
          assert.equal(report.rows.biz_category, 2);
          assert.equal(report.rows.gateway_tracking_quota, 1);
          assert.deepEqual(await importSnapshot(tx, source), report);
          assert.deepEqual((await tx.query('SELECT code,category_id,supplier,version FROM biz_sample')).rows, [
            { code: 'SAMPLE-1', category_id: 'child', supplier: 'Supplier', version: 1 },
          ]);
          assert.deepEqual((await tx.query('SELECT parent_id FROM biz_category WHERE id=$1', ['child'])).rows, [
            { parent_id: 'root-1' },
          ]);
          assert.deepEqual(
            (await tx.query('SELECT count(*)::int AS n FROM sys_user_role WHERE user_id=$1', ['buyer-admin']))
              .rows,
            [{ n: 0 }],
          );
          const changed = structuredClone(source);
          const payload = JSON.parse(changed.main.payload);
          payload.state.samples[0].name = 'Different';
          changed.main.payload = JSON.stringify(payload);
          await assert.rejects(importSnapshot(tx, changed), /target already contains other data/);
          const identity = Object.keys(payload.members)[0];
          const original = { extra: 'keep', kind: '样品实拍', index: 0 };
          await tx.query("UPDATE biz_sample_attachment SET id='native-id',metadata=$1", [original]);
          await tx.query('UPDATE sys_audit_log SET detail=$1', [{ from: 'repository' }]);
          const projected = await readCore(tx);
          const edited = structuredClone(projected.payload) as typeof payload;
          edited.state.samples[0].name = 'Authorized edit';
          edited.state.samples[0].images.unshift('cloud://fixture/new');
          edited.state.samples[0].imageKinds.unshift('商品图');
          await writeCore(tx, projected, edited);
          assert.deepEqual(
            (await tx.query("SELECT file_id,metadata FROM biz_sample_attachment WHERE id='native-id'")).rows,
            [{ file_id: 'cloud://fixture/test', metadata: { ...original, index: 1 } }],
          );
          assert.deepEqual((await tx.query("SELECT detail,version FROM sys_audit_log WHERE id='log-1'")).rows, [
            { detail: { from: 'repository' }, version: 1 },
          ]);

          const { phoneAdmission } = createRequire(import.meta.url)(
            '../cloudfunctions/sencheWarehouse/membership.js',
          );
          const admission = async () => {
            const current = await readCore(tx, { identity, sampleId: 'sample-1' });
            const body = current.payload as typeof payload;
            const member = body.state.users.find((user: { id: string }) => user.id === body.members[identity]);
            return phoneAdmission(body, identity, member);
          };
          assert.equal(await admission(), null);
          await tx.query('UPDATE sys_mp_allowlist SET deleted_at=now(),version=version+1');
          assert.equal((await admission()).code, 'PHONE_NOT_ALLOWED');
          await tx.query("UPDATE sys_user SET deleted_at=now(),version=version+1 WHERE id='buyer-admin'");
          assert.equal((await admission()).code, 'MEMBERSHIP');
          await tx.query('UPDATE sys_user_identity SET deleted_at=now(),version=version+1');
          assert.equal((await admission()).code, 'PHONE_REQUIRED');
          throw rollback;
        }),
        (err) => err === rollback,
      );
    } finally {
      await pool.end();
    }
  },
);


test('public snapshot CLI verifies a fixture without initializing the warehouse', {
  skip: !process.env.PG_TEST_URL,
}, async () => {
  const uri = new URL(process.env.PG_TEST_URL!);
  const control = createPool({ DATABASE_URL: uri.href });
  const database = 'verify_' + randomUUID().replaceAll('-', '');
  const dir = await mkdtemp(join(tmpdir(), 'senche-verify-'));
  try {
    await control.query('CREATE DATABASE ' + database);
    uri.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: uri.href });
    try {
      await migrate(pool);
      const input = join(dir, 'synthetic.json');
      await writeFile(input, JSON.stringify(fixture()));
      const child = spawnSync(process.execPath, ['scripts/postgres-import.mts', '--input', input], {
        encoding: 'utf8', env: { ...process.env, DATABASE_URL: uri.href },
      });
      assert.equal(child.status, 0, child.stderr);
      assert.equal(JSON.parse(child.stdout).dryRun, true);
      await transaction(pool, async tx => {
        assert.equal((await tx.query('SELECT id FROM biz_sample')).rowCount, 0);
        assert.equal((await tx.query('SELECT workspace_id FROM gateway_workspace')).rowCount, 0);
      });
    } finally { await pool.end(); }
  } finally {
    await control.query('DROP DATABASE IF EXISTS ' + database);
    await control.end();
    await rm(dir, { recursive: true, force: true });
  }
});
