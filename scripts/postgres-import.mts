import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { importSnapshot } from '../cloudfunctions/sencheWarehouse/postgres/snapshot.mts';

const { values } = parseArgs({
  options: { input: { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
});
if (!values.input) throw new Error('Usage: node scripts/postgres-import.mts --input snapshot.json [--dry-run]');
const pool = createPool();
try {
  const snapshot: unknown = JSON.parse(await readFile(values.input, 'utf8'));
  const report = await transaction(pool, (tx) => importSnapshot(tx, snapshot, values['dry-run']));
  console.log(JSON.stringify(report, null, 2));
} catch {
  console.error('Snapshot import failed. Check schema version, source fields, references and target contents.');
  process.exitCode = 1;
} finally {
  await pool.end();
}
