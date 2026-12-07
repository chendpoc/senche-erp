import assert from 'node:assert/strict';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';

test('migrations serialize competing initializers and repeated runs preserve seed identity', {
  skip: !process.env.PG_TEST_URL,
}, async () => {
  const pool = createPool({ DATABASE_URL: process.env.PG_TEST_URL });
  try {
    const applied = (await Promise.all([migrate(pool), migrate(pool)])).flat();
    assert.equal(new Set(applied).size, applied.length);
    assert.deepEqual(await migrate(pool), []);
    await transaction(pool, async tx => {
      const roles = await tx.query("SELECT id FROM sys_role WHERE id = ANY($1) ORDER BY id",
        [['auditor', 'internal_buyer', 'super_admin', 'warehouse_manager', 'warehouse_operator']]);
      assert.equal(roles.rowCount, 5);
      const admin = await tx.query("SELECT role_id FROM sys_user_role WHERE user_id = 'system-bootstrap'");
      assert.deepEqual(admin.rows, [{ role_id: 'super_admin' }]);
      const parent = await tx.query("SELECT parent_id FROM sys_menu WHERE id = 'sample.read'");
      assert.equal(parent.rows[0].parent_id, 'sample.list');
    });
  } finally { await pool.end(); }
});
