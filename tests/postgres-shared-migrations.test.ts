import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { createPool } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { loadReleaseMigrations, migrationStatement } from '../scripts/migrate-shared-demo.ts';

test('shared migrations require a pinned release and numeric SQL filenames', () => {
  assert.throws(() => loadReleaseMigrations('main'), /full commit SHA/);
  assert.throws(() => migrationStatement({ name: '../oops.sql', sql: '' }), /Invalid migration filename/);
});

test('shared migration wrapper binds the explicitly configured workspace', () => {
  const previous = process.env.SENCHE_WORKSPACE_ID;
  process.env.SENCHE_WORKSPACE_ID = '0123456789abcdef';
  try {
    const statement = migrationStatement({ name: '001_probe.sql', sql: 'SELECT 1' });
    assert.ok(statement.includes('0123456789abcdef'));
    assert.equal(statement.includes('65bfcd63b4754c74'), false);
  } finally {
    if (previous === undefined) delete process.env.SENCHE_WORKSPACE_ID;
    else process.env.SENCHE_WORKSPACE_ID = previous;
  }
});

test('shared migration SQL supports retry, drift detection, workspace checks, private tables and rollback', {
  skip: !process.env.PG_SHARED_TEST_URL,
}, async () => {
  const pool = createPool({ DATABASE_URL: process.env.PG_SHARED_TEST_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    assert.equal((await client.query("SELECT to_regnamespace('senche') AS schema")).rows[0].schema, null,
      'Supply an empty disposable test database.');
    for (const role of ['anon', 'authenticated', 'service_role']) {
      if (!(await client.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount) {
        await client.query('CREATE ROLE ' + role);
      }
    }
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const migrations = loadReleaseMigrations(sha);
    for (const migration of [...migrations, ...migrations]) await client.query(migrationStatement(migration));
    const sharedOnly = { name: 'shared/999_probe.sql', sql: 'CREATE TABLE shared_probe(i int);' };
    for (let attempt = 0; attempt < 2; attempt++) await client.query(migrationStatement(sharedOnly));
    assert.equal((await client.query("SELECT count(*)::int AS count FROM senche.schema_migration WHERE name LIKE 'shared/%'")).rows[0].count,
      migrations.filter(m => m.name.startsWith('shared/')).length + 1);
    assert.equal((await client.query('SELECT count(*)::int AS count FROM senche.schema_migration')).rows[0].count, migrations.length + 1);
    assert.equal((await client.query("SELECT has_schema_privilege('anon','senche','USAGE') AS access")).rows[0].access, false);
    await client.query('SAVEPOINT drift');
    await assert.rejects(client.query(migrationStatement({ ...migrations[0], sql: '-- changed' })), /Applied migration changed/);
    await client.query('ROLLBACK TO SAVEPOINT drift');
    await client.query('SAVEPOINT broken');
    await assert.rejects(client.query(migrationStatement({ name: '999_broken.sql', sql: 'CREATE TABLE probe(i int); SELECT 1/0;' })), /division by zero/);
    await client.query('ROLLBACK TO SAVEPOINT broken');
    assert.equal((await client.query("SELECT to_regclass('senche.probe') AS probe")).rows[0].probe, null);
    await client.query("INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('0000000000000000')");
    await assert.rejects(client.query(migrationStatement(migrations[0])), /workspace binding mismatch/);
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
});
