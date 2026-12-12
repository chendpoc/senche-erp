import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPool } from '../packages/database/src/database.ts';
import { migrate, migrationDirectory } from '../packages/database/src/migrate.ts';
import { migrationStatement } from '../scripts/migrate-shared.ts';
import { withIsolatedPg } from './helpers/postgres.ts';

const baseline = 'c10a2d7816b0617451527de993e5e63ed7897388';
const migrationPath = 'cloudfunctions/sencheWarehouse/postgres/';
const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' });
const digest = (sql: string) => createHash('sha256').update(sql).digest('hex');

function historicalMigrations(shared: boolean) {
  return (shared ? ['sql', 'shared-sql'] : ['sql']).flatMap(folder => {
    const directory = migrationPath + folder + '/';
    return git('ls-tree', '-r', '--name-only', baseline, '--', directory).trim().split('\n').sort().map(path => ({
      name: (folder === 'shared-sql' ? 'shared/' : '') + path.slice(directory.length),
      sql: git('show', baseline + ':' + path),
    }));
  });
}

async function currentSharedMigrations() {
  const migrations = [];
  for (const shared of [false, true]) {
    const directory = migrationDirectory(shared);
    for (const name of (await readdir(directory)).filter(name => /^\d+_[a-z_]+\.sql$/.test(name)).sort()) {
      migrations.push({ name: (shared ? 'shared/' : '') + name, sql: await readFile(new URL(name, directory), 'utf8') });
    }
  }
  return migrations;
}

test('direct PG upgrades a baseline database while preserving migration records', {
  skip: !process.env.PG_TEST_URL,
}, async () => {
  await withIsolatedPg(async pool => {
    const records = async () => (await pool.query('SELECT * FROM senche.schema_migration ORDER BY name')).rows;
    const client = await pool.connect();
    try {
      await client.query('BEGIN; CREATE SCHEMA senche; SET LOCAL search_path TO senche,pg_catalog,pg_temp');
      await client.query('CREATE TABLE schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
      for (const { name, sql } of historicalMigrations(false)) {
        await client.query(sql);
        await client.query('INSERT INTO schema_migration(name,checksum) VALUES ($1,$2)', [name, digest(sql)]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
    const before = await records();
    assert.ok((await migrate(pool)).includes('033_ready_upload_references.sql'));
    assert.deepEqual(await migrate(pool), []);
    const upgraded = await records();
    assert.deepEqual(upgraded.filter(row => before.some(old => old.name === row.name)), before);
    await pool.query('DROP SCHEMA senche CASCADE');
    await migrate(pool);
    assert.deepEqual((await records()).map(({ name, checksum }) => ({ name, checksum })),
      upgraded.map(({ name, checksum }) => ({ name, checksum })));
  });
});

const baselines = [
  { label: 'main', unapplied: [] },
  {
    label: 'the reviewed CloudBase migration history',
    // Read-only target inspection on 2026-12-12 found these main migrations unapplied.
    unapplied: [
      '028_workspace_authority_prerequisites.sql',
      '029_session_policy.sql',
      '030_workspace_authority.sql',
      'shared/115_workspace_authority.sql',
    ],
  },
];

for (const { label, unapplied } of baselines) {
  test(`shared PG upgrades ${label} and passes the readiness RPC`, {
    skip: !process.env.PG_SHARED_TEST_URL,
  }, async () => {
    const pool = createPool({ DATABASE_URL: process.env.PG_SHARED_TEST_URL });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      assert.equal((await client.query("SELECT to_regnamespace('senche') AS schema")).rows[0].schema, null,
        'Supply an empty disposable shared test database.');
      for (const role of ['anon', 'authenticated', 'service_role']) {
        if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) {
          await client.query('CREATE ROLE ' + role);
        }
      }
      for (const migration of historicalMigrations(true)) {
        if (!unapplied.includes(migration.name)) await client.query(migrationStatement(migration));
      }
      const records = async () => (await client.query('SELECT * FROM senche.schema_migration ORDER BY name')).rows;
      await client.query('INSERT INTO senche.gateway_workspace (workspace_id) VALUES ($1)', [process.env.SENCHE_WORKSPACE_ID]);
      const before = await records();
      const migrations = await currentSharedMigrations();
      for (const migration of [...migrations, ...migrations]) await client.query(migrationStatement(migration));
      const after = await records();
      assert.deepEqual(after.filter(row => before.some(old => old.name === row.name)), before);
      assert.deepEqual(after.map(({ name, checksum }) => [name, checksum]),
        migrations.map(({ name, sql }) => [name, digest(sql)]));
      const { rows } = await client.query('SELECT public.senche_stage_one_ready_v1($1, $2::jsonb) AS ready', [
        process.env.SENCHE_WORKSPACE_ID, JSON.stringify(migrations.map(({ name, sql }) => [name, digest(sql)])),
      ]);
      assert.equal(rows[0].ready.ready, true);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await pool.end();
    }
  });
}
