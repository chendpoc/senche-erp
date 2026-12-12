import { readFile } from 'node:fs/promises';
import { executableMigrationSql } from '../../cloudfunctions/sencheWarehouse/postgres/migrate.ts';

export async function sharedMigration(name: string) {
  const filename = name.endsWith('.sql') ? name : name + '.sql';
  if (!/^\d+_[a-z_]+\.sql$/.test(filename)) throw new Error('Invalid shared migration name');
  return executableMigrationSql(await readFile(
    new URL('../../cloudfunctions/sencheWarehouse/postgres/shared-sql/' + filename, import.meta.url),
    'utf8',
  ));
}
