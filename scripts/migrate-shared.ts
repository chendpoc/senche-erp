// Run from the project checkout: node scripts/migrate-shared.ts --apply <full HEAD SHA>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { workspaceIdFrom } from '../packages/constants/src/workspace.ts';
import { executableMigrationSql } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { productionTarget } from '../packages/constants/src/target.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = 'cloudfunctions/sencheWarehouse/postgres/';
const envId = productionTarget.envId;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });

export function loadReleaseMigrations(sha: string) {
  if (!/^[a-f0-9]{40}$/.test(sha) || git('rev-parse', 'HEAD').trim() !== sha) {
    throw new Error('Supply the full commit SHA of the checked-out release.');
  }
  workspaceIdFrom(process.env);
  const target = JSON.parse(git('show', sha + ':apps/miniprogram/config/target-contract.json'));
  if (target.envId !== envId || target.appId !== productionTarget.appId || target.functionName !== productionTarget.functionName) {
    throw new Error('Release does not match the configured production target.');
  }
  const files = git('ls-tree', '-rz', '--name-only', sha, '--', directory + 'sql', directory + 'shared-sql').split('\0');
  const migrations = ['sql', 'shared-sql'].flatMap(folder => {
    const prefix = directory + folder + '/';
    return files.filter(file => file.startsWith(prefix)).map(file => file.slice(prefix.length))
      .filter(name => /^\d+_[a-z_]+\.sql$/.test(name)).sort().map(name => ({
        name: folder === 'sql' ? name : 'shared/' + name,
        sql: git('show', sha + ':' + prefix + name),
      }));
  });
  if (!migrations.length || migrations[0].name.startsWith('shared/')) throw new Error('Release lacks base migrations.');
  return migrations;
}

type Migration = { name: string; sql: string };

export function migrationStatement({ name, sql }: Migration) {
  const workspaceId = workspaceIdFrom(process.env);
  if (!/^(?:shared\/)?\d+_[a-z_]+\.sql$/.test(name)) throw new Error('Invalid migration filename.');
  const checksum = sha256(sql);
  const block = '$migration_' + checksum + '$';
  const literal = '$sql_' + checksum + '$';
  if (sql.includes(block) || sql.includes(literal)) throw new Error('SQL delimiter collision.');
  const executable = executableMigrationSql(sql);
  return `DO ${block}
DECLARE recorded text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(812234091);
  SET LOCAL search_path = senche, pg_catalog, pg_temp;
  CREATE SCHEMA IF NOT EXISTS senche;
  REVOKE ALL ON SCHEMA senche FROM PUBLIC, anon, authenticated;
  IF pg_catalog.has_schema_privilege('anon', 'senche', 'USAGE')
     OR pg_catalog.has_schema_privilege('authenticated', 'senche', 'USAGE') THEN
    RAISE EXCEPTION 'Private schema is accessible to API users';
  END IF;
  IF pg_catalog.to_regclass('senche.gateway_workspace') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM senche.gateway_workspace WHERE workspace_id <> '${workspaceId}') THEN
      RAISE EXCEPTION 'PostgreSQL workspace binding mismatch';
    END IF;
  END IF;
  CREATE TABLE IF NOT EXISTS senche.schema_migration
    (name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now());
  SELECT m.checksum INTO recorded FROM senche.schema_migration m WHERE m.name = '${name}';
  IF FOUND THEN
    IF recorded <> '${checksum}' THEN RAISE EXCEPTION 'Applied migration changed: ${name}'; END IF;
  ELSE
    EXECUTE ${literal}${executable}${literal};
    INSERT INTO senche.schema_migration (name, checksum) VALUES ('${name}', '${checksum}');
  END IF;
END ${block};`;
}

function apply(sha: string) {
  for (const migration of loadReleaseMigrations(sha)) {
    const result = execFileSync('tcb', ['db', 'execute', '-r', 'ap-shanghai', '-e', envId,
      '--sql', migrationStatement(migration), '--json'], { cwd: root, encoding: 'utf8' });
    const response = JSON.parse(result);
    if (response.error || !response.data?.RequestId) throw new Error('Migration not acknowledged: ' + migration.name);
    console.log(migration.name, response.data.RequestId);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== '--apply') throw new Error('Usage: --apply <full HEAD SHA>');
  apply(process.argv[3]);
}
