import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const productionWorkspace = '65bfcd63b4754c74';
const files = [
  'cloudfunctions/sencheWarehouse/postgres/sql/028_workspace_authority_prerequisites.sql',
  'cloudfunctions/sencheWarehouse/postgres/sql/030_workspace_authority.sql',
  'cloudfunctions/sencheWarehouse/postgres/shared-sql/115_workspace_authority.sql',
];

test('workspace authority migrations use the database binding, not a production literal', () => {
  for (const file of files) {
    const sql = readFileSync(new URL('../' + file, import.meta.url), 'utf8');
    assert.equal(sql.includes(productionWorkspace), false, file);
    assert.match(sql, /require_workspace_v1/);
  }
});
