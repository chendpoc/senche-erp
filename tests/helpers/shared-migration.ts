import { readFile } from 'node:fs/promises';
import { executableMigrationSql } from '../../packages/database/src/migrate.ts';

export async function sharedMigration(name: string) {
  const filename = name.endsWith('.sql') ? name : name + '.sql';
  if (!/^\d+_[a-z_]+\.sql$/.test(filename)) throw new Error('Invalid shared migration name');
  return executableMigrationSql(await readFile(
    new URL('../../packages/database/src/shared-sql/' + filename, import.meta.url),
    'utf8',
  ));
}
