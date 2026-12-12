import { createTestActor } from './helpers/postgres.ts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { invitationAdmin, nativeAuth } from '../packages/database/src/native-auth.ts';
import test from 'node:test';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import {
  accessibleSampleIds,
  assertSampleAccess,
  dispatchRbac,
  requirePermissions,
} from '../packages/database/src/rbac.ts';
import type { Actor } from '../packages/database/src/rbac.ts';
import { bindDatabaseWorkspace } from '../packages/database/src/workspace.ts';
import { grantable } from '../packages/database/src/rbac-store.ts';
const appId = 'wx0d1335302a36aa18';
const openId = 'rbac-native-openid-fixture';
const workspace = '0123456789abcdef';
test(
  'invitation governance and operation-specific PostgreSQL scope checks',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const uri = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: uri.href });
    const db = 'senche_roles_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    uri.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: uri.href });
    const admin: Actor = createTestActor();
    const buyer: Actor = { userId: 'alice', clientScope: 'miniprogram' };
    const secret = 'fixture-only'.repeat(4);
    const act = (command: string, input: Record<string, unknown>, actor = admin) =>
      transaction(pool, (tx) => dispatchRbac(tx, actor, command, input, secret));
    const rev = (row: Record<string, unknown>) => ({ id: row.id, version: row.version });
    try {
      await migrate(pool);
      await transaction(pool, async (tx) => {
        await bindDatabaseWorkspace(tx, workspace);
        await tx.query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'");
      });
      const role = await act('rbac.roles.create', {
        id: 'review',
        name: '只读导出',
        data_scope: 'ALL',
        menu_ids: ['sample:export:xlsx'],
      });
      assert.ok(role.id);
      const dept = await act('rbac.departments.create', { id: 'dept1', name: '采购部', parent_id: 'root' });
      await act('rbac.departments.create', { id: 'subdept', name: '采购组', parent_id: 'dept1' });
      await assert.rejects(act('rbac.departments.update', { ...rev(dept), parent_id: 'subdept' }), {
        status: 400,
      });
      const alice = await act('rbac.users.create', {
        id: 'alice',
        name: '甲',
        dept_id: 'dept1',
        status: 'active',
        role_ids: ['internal_buyer', 'review'],
      });
      await act('rbac.users.create', {
        id: 'bob',
        name: '乙',
        dept_id: 'subdept',
        status: 'active',
        role_ids: ['warehouse_operator'],
      });
      await act('rbac.users.create', {
        id: 'clerk',
        name: '丙',
        dept_id: 'dept1',
        status: 'active',
        role_ids: ['warehouse_operator'],
      });
      await transaction(pool, async (tx) => {
        await tx.query(
          `INSERT INTO biz_sample (id,code,owner_id,status,name) VALUES ('a','A','alice','open','甲'),('b','B','bob','open','乙'),('z','Z','system-bootstrap','open','管理员')`,
        );
        // Export scope tests require the same explicit approval as production.
        await tx.query("UPDATE sys_user SET service_fields=jsonb_set(coalesce(service_fields,'{}'::jsonb),'{attributes}',coalesce(service_fields->'attributes','{}'::jsonb)||jsonb_build_object('sampleExport',true)) WHERE id='alice'");
        assert.deepEqual(await accessibleSampleIds(tx, buyer, 'sample:record:update'), ['a']);
        assert.deepEqual(await accessibleSampleIds(tx, buyer, 'sample:export:xlsx'), ['a', 'b', 'z']);
        assert.deepEqual(
          await accessibleSampleIds(
            tx,
            { userId: 'clerk', clientScope: 'miniprogram' },
            'sample:record:update',
          ),
          ['a', 'b'],
        );
        for (const target of ['b', 'missing'])
          await assert.rejects(assertSampleAccess(tx, buyer, 'sample:record:update', target), {
            status: 403,
          });
        await assert.rejects(requirePermissions(tx, buyer, ['sys:role:manage']), { status: 403 });
      });
      await act('rbac.roles.create', {
        id: 'own-dept',
        name: '本部只读',
        data_scope: 'DEPT',
        menu_ids: ['sample:list:view'],
      });
      await act('rbac.users.create', {
        id: 'local-reader',
        name: '本部人员',
        dept_id: 'dept1',
        status: 'active',
        role_ids: ['own-dept'],
      });
      await transaction(pool, (tx) =>
        tx.query("INSERT INTO biz_shelf(id,code,name) VALUES('shelf-test','S-TEST','测试货架')"),
      );
      const custom = await act('rbac.roles.create', {
        id: 'shelf-reader',
        name: '特定货架',
        data_scope: 'CUSTOM',
        menu_ids: ['sample:list:view'],
        shelf_ids: ['shelf-test'],
      });
      await act('rbac.users.create', {
        id: 'scoped',
        name: '特定人员',
        dept_id: null,
        status: 'active',
        role_ids: ['shelf-reader'],
      });
      await transaction(pool, async (tx) => {
        await tx.query(
          "INSERT INTO biz_sample_unit(id,sample_id,shelf_id,status) VALUES ('unit','b','shelf-test','stored')",
        );
        const idsFor = (userId: string) =>
          accessibleSampleIds(tx, { userId, clientScope: 'web' }, 'sample:list:view');
        assert.deepEqual(await idsFor('local-reader'), ['a']);
        assert.deepEqual(await idsFor('scoped'), ['b']);
      });
      await act('rbac.roles.update', { ...rev(custom), dept_ids: ['dept1'], shelf_ids: [] });
      assert.deepEqual(
        await transaction(pool, (tx) =>
          accessibleSampleIds(tx, { userId: 'scoped', clientScope: 'web' }, 'sample:list:view'),
        ),
        ['a'],
      );
      const roleManager: Actor = { userId: 'role-admin', clientScope: 'web' };
      const manageRole = await act('rbac.roles.create', {
        id: 'roles-manager-all', name: '角色维护', data_scope: 'ALL', menu_ids: ['sys:role:manage'],
      });
      await act('rbac.roles.create', {
        id: 'reader-self', name: '本人只读', data_scope: 'SELF', menu_ids: ['sample:list:view'],
      });
      const broadReader = await act('rbac.roles.create', {
        id: 'reader-all', name: '全库只读', data_scope: 'ALL', menu_ids: ['sample:list:view'],
      });
      await act('rbac.users.create', {
        id: roleManager.userId, name: '角色专员', dept_id: 'dept1', status: 'active',
        role_ids: ['roles-manager-all', 'reader-self'],
      });
      for (const action of ['rbac.menus.list', 'rbac.departments.list']) {
        await assert.rejects(act(action, {}, roleManager), {status: 403});
      }
      const createOptions = await act('rbac.roles.options', {}, roleManager);
      assert.deepEqual(createOptions.menus.map((m: {id:string}) => m.id).sort(), ['sample:list:view','sys:role:manage']);
      assert.deepEqual(createOptions.departments, []);
      assert.deepEqual(createOptions.shelves, []);
      assert.equal(createOptions.canSetScope, false);
      const newRole = await act('rbac.roles.create', {
        id: 'delegated-read', name: '委派只读', data_scope: 'SELF', menu_ids: ['sample:list:view'],
      }, roleManager);
      await act('rbac.roles.update', {...rev(newRole), name: '已修改'}, roleManager);
      assert.deepEqual((await act('rbac.roles.options', {roleId:manageRole.id}, roleManager)).menus.map((m: {id:string}) => m.id), ['sys:role:manage']);
      await assert.rejects(act('rbac.roles.options', {roleId:broadReader.id}, roleManager), {status:403});
      await assert.rejects(transaction(pool, tx => grantable(tx, roleManager, [broadReader.id])), {status:403});
      for (const change of [{name:'绕过'}, {menu_ids:['sample:list:view']}]) {
        await assert.rejects(act('rbac.roles.update', {...rev(broadReader), ...change}, roleManager), {status:403});
      }
      await assert.rejects(act('rbac.roles.update', {
        ...rev(manageRole), menu_ids: ['sys:role:manage', 'sample:list:view'],
      }, roleManager), {status:403});
      await assert.rejects(act('rbac.roles.create', {
        id:'denied-role', name:'越权角色', data_scope:'SELF', menu_ids:['sys:user:manage'],
      }, roleManager), {status:403});
      await act('rbac.users.create', {
        id: 'manager',
        name: '主管',
        dept_id: 'root',
        status: 'active',
        role_ids: ['warehouse_manager'],
      });
      await assert.rejects(
        transaction(pool, (tx) => invitationAdmin(tx, buyer, 'create', { user_id: 'bob' }, workspace)),
        { status: 403 },
      );
      const superRow = await transaction(
        pool,
        async (tx) => (await tx.query("SELECT id,version FROM sys_user WHERE id='system-bootstrap'")).rows[0],
      );
      await assert.rejects(act('rbac.users.update', { ...rev(superRow), status: 'disabled' }), {
        status: 403,
      });
      await assert.rejects(act('rbac.users.delete', rev(superRow)), { status: 403 });
      const invite = (operation: 'create' | 'list' | 'revoke' | 'unbind', input: Record<string, unknown>) =>
        transaction(pool, (tx) => invitationAdmin(tx, admin, operation, input, workspace));
      const entry = await invite('create', { user_id: 'alice' });
      const list = await invite('list', { user_id: 'alice' });
      assert.equal(list.rows[0].id, entry.id);
      assert.equal(list.rows[0].code, undefined);
      assert.equal(list.rows[0].code_digest, undefined);
      const context = { client: 'miniprogram' as const, appId, openId };
      const native = (action: string, args: unknown[] = []) =>
        transaction(pool, (tx) => nativeAuth(tx, action, args, context, workspace));
      const redeemed = await native('auth.inviteRedeem', [entry.code]);
      assert.equal(redeemed.ok, true, JSON.stringify(redeemed));
      assert.equal(redeemed.data?.user.id, 'alice');
      await act('rbac.users.update', { ...rev(alice), role_ids: ['internal_buyer'] });
      await transaction(pool, async (tx) => {
        assert.deepEqual(await accessibleSampleIds(tx, buyer, 'sample:record:update'), ['a']);
        await assert.rejects(requirePermissions(tx, buyer, ['sample:export:xlsx']), { status: 403 });
      });
      await assert.rejects(invite('unbind', { user_id: 'alice', version: alice.version }), {
        code: 'CONFLICT_VERSION_MISMATCH',
      });
      const current = await transaction(
        pool,
        async (tx) => (await tx.query("SELECT version FROM sys_user WHERE id='alice'")).rows[0].version,
      );
      await invite('unbind', { user_id: 'alice', version: current });
      assert.equal((await native('auth.mpSession')).code, 'INVITE_REQUIRED');
      assert.equal(
        (await transaction(pool, async (tx) =>
          (await tx.query("SELECT id FROM sys_user_identity WHERE user_id='alice' AND deleted_at IS NULL")).rowCount,
        )),
        0,
      );

      const replacement = await invite('create', { user_id: 'alice' });
      assert.equal((await native('auth.inviteRedeem', [replacement.code])).ok, true);
      const revoked = await invite('create', { user_id: 'alice' });
      await invite('revoke', { id: revoked.id, version: revoked.version });
      assert.equal((await native('auth.inviteRedeem', [revoked.code])).code, 'INVITE_REVOKED');
      const active = await transaction(
        pool,
        async (tx) => (await tx.query("SELECT version FROM sys_user WHERE id='alice'")).rows[0].version,
      );
      await act('rbac.users.update', { id: 'alice', version: active, status: 'disabled' });
      assert.equal((await native('auth.mpSession')).code, 'ACCOUNT_DISABLED');
      const logs = await transaction(pool, async (tx) =>
        (await tx.query('SELECT detail FROM sys_audit_log WHERE object_id=ANY($1)', [[entry.id, replacement.id, revoked.id, 'alice']])).rows,
      );
      assert.ok(logs.length >= 4);
      assert.ok(!JSON.stringify(logs).includes(entry.code));
      assert.ok(!JSON.stringify(logs).includes(replacement.code));
      assert.ok(!JSON.stringify(logs).includes(revoked.code));
    } finally {
      await pool.end();
      try {
        await control.query('DROP DATABASE ' + db);
      } finally {
        await control.end();
      }
    }
  },
);
