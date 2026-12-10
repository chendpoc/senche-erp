import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPool, transaction } from '@senche/warehouse/postgres/database';
import { migrate } from '@senche/warehouse/postgres/migrate';
import {
  accessibleSampleIds,
  assertSampleAccess,
  dispatchRbac,
} from '@senche/warehouse/postgres/rbac';

test(
  'custom category and bound-warehouse grants select only rows attached to that operation',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const ctl = createPool({ DATABASE_URL: url.href });
    const database = 'nest_scope_' + randomBytes(8).toString('hex');
    await ctl.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '1357246813572468';
    const admin = { userId: 'system-bootstrap', clientScope: 'web' as const };
    const limited = { userId: 'buyer', clientScope: 'web' as const };
    const invoke = (action: string, body: unknown) =>
      transaction(pool, (tx) => dispatchRbac(tx, admin, action, body, 's'.repeat(32)));
    const visible = () =>
      transaction(pool, (tx) => accessibleSampleIds(tx, limited, 'sample:list:view'));
    try {
      await migrate(pool);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [
        workspace,
      ]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query(
        "INSERT INTO senche.biz_category(id,name) VALUES('edible','食品'),('tools','工具')",
      );
      await pool.query(
        "INSERT INTO senche.biz_sample(id,name,code,status,category_id) VALUES ('food','食品','F','open','edible'),('tool','工具','T','open','tools'),('loose','待分类','N','open',NULL)",
      );
      const grant = await invoke('rbac.roles.create', {
        id: 'category-reader',
        name: '食品台账',
        data_scope: 'CUSTOM',
        menu_ids: ['sample:list:view'],
        category_ids: ['edible'],
      });
      await invoke('rbac.users.create', {
        id: 'buyer',
        name: '品类读者',
        dept_id: 'root',
        status: 'active',
        role_ids: [grant.id],
      });
      assert.deepEqual(await visible(), ['food']);
      await assert.rejects(
        transaction(pool, (tx) => assertSampleAccess(tx, limited, 'sample:list:view', 'tool')),
        { status: 403 },
      );
      await assert.rejects(
        invoke('rbac.roles.update', {
          id: grant.id,
          version: grant.version,
          workspace_ids: ['ffffffffffffffff'],
        }),
        { status: 400 },
      );
      await invoke('rbac.roles.create', {
        id: 'warehouse-supplement',
        name: '全仓补录',
        data_scope: 'CUSTOM',
        menu_ids: ['sample:record:supplement'],
        workspace_ids: [workspace],
      });
      await pool.query(
        "INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES('buyer-other','buyer','warehouse-supplement')",
      );
      assert.deepEqual(await visible(), ['food']);
      assert.deepEqual(
        await transaction(pool, (tx) =>
          accessibleSampleIds(tx, limited, 'sample:record:supplement'),
        ),
        ['food', 'loose', 'tool'],
      );
      const updated = await invoke('rbac.roles.update', {
        id: grant.id,
        version: grant.version,
        category_ids: [],
        workspace_ids: [workspace],
      });
      assert.deepEqual(await visible(), ['food', 'loose', 'tool']);
      await invoke('rbac.roles.update', {
        id: grant.id,
        version: updated.version,
        workspace_ids: [],
      });
      assert.deepEqual(await visible(), []);
    } finally {
      await pool.end();
      await ctl.query('DROP DATABASE ' + database);
      await ctl.end();
    }
  },
);
