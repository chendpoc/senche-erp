import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';
import {
  accessibleSampleIds,
  assertSampleAccess,
  dispatchRbac,
  requirePermissions,
} from '../cloudfunctions/sencheWarehouse/postgres/rbac.mts';
import type { Actor } from '../cloudfunctions/sencheWarehouse/postgres/rbac.mts';
import { phoneNumberFields } from '../cloudfunctions/sencheWarehouse/postgres/auth.mts';
const require = createRequire(import.meta.url);
test(
  'allowlist, governance, and operation-specific PostgreSQL scope checks',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const uri = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: uri.href });
    const db = 'senche_roles_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    uri.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: uri.href });
    const admin: Actor = { userId: 'system-bootstrap', clientScope: 'web' };
    const buyer: Actor = { userId: 'alice', clientScope: 'miniprogram' };
    const secret = 'fixture-only'.repeat(4);
    const act = (command: string, input: Record<string, unknown>, actor = admin) =>
      transaction(pool, (tx) => dispatchRbac(tx, actor, command, input, secret));
    const rev = (row: Record<string, unknown>) => ({ id: row.id, version: row.version });
    try {
      await migrate(pool);
      await transaction(pool, (tx) =>
        tx.query("UPDATE sys_user SET status='active' WHERE id='system-bootstrap'"),
      );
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
      const manager: Actor = { userId: 'manager', clientScope: 'web' };
      await act('rbac.users.create', {
        id: 'manager',
        name: '主管',
        dept_id: 'root',
        status: 'active',
        role_ids: ['warehouse_manager'],
      });
      const options = await act('allowlist.options', {}, manager);
      assert.ok(options.roles.some((r: { id: string }) => r.id === 'internal_buyer'));
      assert.ok(!options.roles.some((r: { id: string }) => r.id === 'super_admin'));
      await assert.rejects(
        act(
          'allowlist.create',
          { dept_id: 'root', preset_role_ids: ['super_admin'], phone: '13800009999' },
          manager,
        ),
        { status: 403 },
      );
      await assert.rejects(act('allowlist.list', {}, buyer), { status: 403 });
      const superRow = await transaction(
        pool,
        async (tx) => (await tx.query("SELECT id,version FROM sys_user WHERE id='system-bootstrap'")).rows[0],
      );
      await assert.rejects(act('rbac.users.update', { ...rev(superRow), status: 'disabled' }), {
        status: 403,
      });
      await assert.rejects(act('rbac.users.delete', rev(superRow)), { status: 403 });
      const presets = { dept_id: 'dept1', preset_role_ids: ['internal_buyer'] };
      const entry = await act('allowlist.create', { ...presets, phone: '+86 138-0000-1001', name: '甲' });
      const list = await act('allowlist.list', { search: '13800001001' });
      assert.equal(list.rows[0].phone_masked, '138****1001');
      assert.equal(list.rows[0].phone_hmac, undefined);
      await assert.rejects(act('allowlist.create', { ...presets, phone: '13800001001' }), {
        code: 'ALREADY_EXISTS',
      });
      const csv = await act('allowlist.batchImport', {
        ...presets,
        format: 'csv',
        content: '手机号,姓名\r\n13800001001,甲\r\n13800001002,乙\r\ninvalid,丙',
      });
      assert.deepEqual(csv, {
        added: 1,
        duplicates: 1,
        errors: [{ row: 4, message: '手机号或姓名格式无效' }],
      });
      const excel = require('../tools/node_modules/exceljs');
      const workbook = new excel.Workbook();
      workbook.addWorksheet('名单').addRows([
        ['phone', 'name'],
        ['13800001002', '乙'],
        [13800001003, '丁'],
      ]);
      const xlsx = await act('allowlist.batchImport', {
        ...presets,
        format: 'xlsx',
        content: Buffer.from(await workbook.xlsx.writeBuffer()).toString('base64'),
      });
      assert.deepEqual(xlsx, { added: 1, duplicates: 1, errors: [] });
      await assert.rejects(
        act('allowlist.batchImport', { ...presets, format: 'xlsx', content: 'not-a-workbook' }),
        { status: 400 },
      );
      const { phoneHmac, phoneMasked } = phoneNumberFields('13800001001', secret);
      await transaction(pool, async (tx) => {
        await tx.query('UPDATE sys_user SET phone_hmac=$1,phone_masked=$2 WHERE id=$3', [
          phoneHmac,
          phoneMasked,
          alice.id,
        ]);
        await tx.query('UPDATE sys_mp_allowlist SET bound_user_id=$1 WHERE id=$2', [alice.id, entry.id]);
        await tx.query(
          "INSERT INTO sys_user_identity(id,user_id,provider,openid) VALUES ('identity','alice','wechat_openid_sha256','old')",
        );
        await tx.query(
          "INSERT INTO sys_user_access_token(id,user_id,token_digest,expires_at,client_scope) VALUES ('token','alice','digest',now()+interval '15 minutes','miniprogram')",
        );
      });
      const updated = await act('allowlist.update', {
        ...rev(entry),
        preset_role_ids: ['internal_buyer'],
        sync_user: true,
        expires_at: '2030-01-01T00:00:00Z',
      });
      await assert.rejects(act('allowlist.revoke', rev(entry)), { code: 'CONFLICT_VERSION_MISMATCH' });
      await transaction(pool, async (tx) => {
        assert.deepEqual(await accessibleSampleIds(tx, buyer, 'sample:record:update'), ['a']);
        await assert.rejects(requirePermissions(tx, buyer, ['sample:export:xlsx']), { status: 403 });
        assert.ok(
          (await tx.query("SELECT revoked_at FROM sys_user_access_token WHERE id='token'")).rows[0]
            .revoked_at,
        );
      });
      const unbound = await act('allowlist.unbindWechat', rev(updated));
      const rebound = await act('allowlist.rebindPhone', { ...rev(unbound), phone: '13800001011' });
      const disabled = await act('allowlist.revoke', rev(rebound));
      assert.equal(disabled.id, entry.id);
      await transaction(pool, async (tx) => {
        const row = (
          await tx.query('SELECT active,bind_status,reserved_user_id FROM sys_mp_allowlist WHERE id=$1', [
            entry.id,
          ])
        ).rows[0];
        assert.deepEqual(row, { active: false, bind_status: 'unbound', reserved_user_id: 'alice' });
        assert.equal(
          (await tx.query("SELECT id FROM sys_user_identity WHERE id='identity' AND deleted_at IS NULL"))
            .rowCount,
          0,
        );
        const logs = await tx.query('SELECT detail FROM sys_audit_log WHERE object_id=$1', [entry.id]);
        assert.equal(logs.rowCount, 5);
        assert.ok(!JSON.stringify(logs.rows).includes('13800001001'));
      });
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
