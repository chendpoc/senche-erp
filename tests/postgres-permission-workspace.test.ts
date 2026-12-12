import assert from 'node:assert/strict';
import test from 'node:test';
import { withIsolatedPg } from './helpers/postgres.ts';
import { transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';
import { loadPermissions } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';

test('sample export permission is independent of the bound workspace', { skip: !process.env.PG_TEST_URL }, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    await pool.query("INSERT INTO senche.sys_user(id,name,status,service_fields) VALUES ('actor','Actor','active','{}')");
    await pool.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('grant','actor','warehouse_manager')");
    const permissions = () => transaction(pool, (tx) => loadPermissions(tx, 'actor', 'web'));
    const bind = async (workspace: string) => {
      await pool.query('DELETE FROM senche.gateway_workspace');
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [workspace]);
    };
    for (const workspace of ['65bfcd63b4754c74', '0123456789abcdef']) {
      await bind(workspace);
      assert.equal((await permissions()).includes('sample:export:xlsx'), false, workspace);
    }
    await pool.query("UPDATE senche.sys_user SET service_fields=jsonb_build_object('attributes',jsonb_build_object('sampleExport',true)) WHERE id='actor'");
    for (const workspace of ['65bfcd63b4754c74', '0123456789abcdef']) {
      await bind(workspace);
      assert.equal((await permissions()).includes('sample:export:xlsx'), true, workspace);
    }
  });
});
