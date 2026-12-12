import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { Pool } from 'pg';
import { createPool, transaction } from './database.ts';

export function executableMigrationSql(sql: string) {
  return sql.replace(/^CREATE FUNCTION /gm, 'CREATE OR REPLACE FUNCTION ');
}

export function migrationDirectory(shared = false) {
  return new URL(shared ? './shared-sql/' : './sql/', import.meta.url);
}

export async function migrate(pool: Pool) {
  const directory = migrationDirectory();
  const files = (await readdir(directory)).filter(name => /^\d+_[a-z_]+\.sql$/.test(name)).sort();
  if (!files.length) throw new Error('No PostgreSQL migrations found');
  return transaction(pool, async tx => {
    await tx.query('SELECT pg_advisory_xact_lock(812234091)');
    await tx.query('CREATE SCHEMA IF NOT EXISTS senche');
    await tx.query('CREATE TABLE IF NOT EXISTS senche.schema_migration (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const applied: string[] = [];
    for (const name of files) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      const hash = createHash('sha256').update(sql).digest('hex');
      const { rows } = await tx.query<{checksum: string}>('SELECT checksum FROM senche.schema_migration WHERE name=$1', [name]);
      if (rows.length) {
        if (rows[0].checksum !== hash) throw new Error('Applied migration changed: ' + name);
        continue;
      }
      await tx.query(sql);
      await tx.query('INSERT INTO senche.schema_migration (name, checksum) VALUES ($1,$2)', [name, hash]);
      applied.push(name);
    }
    return applied;
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = createPool();
  try { console.log(JSON.stringify({ applied: await migrate(pool) })); }
  catch { console.error('PostgreSQL migration failed'); process.exitCode = 1; }
  finally { await pool.end(); }
}
