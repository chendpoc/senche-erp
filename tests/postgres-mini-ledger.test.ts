import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { productionTarget } from '../packages/constants/src/target.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { sharedMigration } from './helpers/shared-migration.ts';

test('native ledger uses bounded preview, shared XLSX projection, and live authorization', {
  skip: !process.env.PG_TEST_URL,
}, async () => {
  await withIsolatedPg(async (pool) => {
    await migrate(pool);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role])).rowCount)
        await pool.query('CREATE ROLE ' + role);
    }
    const migrationDir = new URL('../packages/database/src/shared-sql/', import.meta.url);
    for (const name of (await readdir(migrationDir)).filter(file => /^\d+_[a-z_]+\.sql$/.test(file)).sort())
      await pool.query(await sharedMigration(name));
    const appId = productionTarget.appId;
    const identity = nativeIdentityDigest(appId, 'fixture-native-ledger-buyer');
    await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1) ON CONFLICT DO NOTHING', [workspace]);
    await pool.query(`UPDATE senche.sys_user SET status='active',service_fields='{"attributes":{"sampleExport":true}}'
      WHERE id='system-bootstrap'`);
    await pool.query(`INSERT INTO senche.sys_user_identity(id,user_id,provider,appid,openid)
      VALUES ('ledger-binding','system-bootstrap','wechat_openid_sha256',$1,$2)`, [appId,identity]);
    await pool.query(`
      INSERT INTO senche.biz_category(id,parent_id,name) VALUES ('test-root',NULL,'根分类'),('test-child','test-root','子分类');
      INSERT INTO senche.biz_shelf(id,code,name) VALUES ('test-shelf','TEST-SHELF','样品架');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,supplier,brand,delivery_mode,created_at)
      SELECT 'ledger-'||n,'CODE-'||n,'测试样品 '||n,'pending','system-bootstrap','test-child','私有厂家','私有品牌','onsite',
        TIMESTAMPTZ '2026-01-01 16:00:00+00' + n*interval '1 minute' FROM generate_series(1,12) n;
      INSERT INTO senche.biz_sample_unit(id,sample_id,shelf_id,status) VALUES
        ('unit-1','ledger-1','test-shelf','stored'),('unit-2','ledger-2','test-shelf','pending');
      INSERT INTO senche.biz_sample(id,code,name,status,owner_id,category_id,created_at,archived_at)
        VALUES ('archived','ARCHIVED','Archived','pending','system-bootstrap','test-child',now(),now());
    `);
    const rpc = async (operation: string, payload: unknown) => (await pool.query(
      'SELECT public.senche_native_material_v1($1,$2,$3,$4,$5,NULL,NULL) AS result',
      [workspace,appId,identity,operation,payload],
    )).rows[0].result;
    const ledger = (query: object, preview = true) => rpc('excel.miniLedger', { query, preview });
    const options = () => rpc('excel.ledgerOptions', {});
    const available = await options();
    assert.ok(available.categories.some((item: { id: string; name: string }) =>
      item.id === 'test-child' && item.name === '根分类 / 子分类'));
    assert.deepEqual(available.shelves, [{ id: 'test-shelf', name: '样品架' }]);
    assert.ok(available.owners.some((item: { id: string }) => item.id === 'system-bootstrap'));

    const filters = { scope: 'filtered', categoryId: 'test-root', statuses: ['onsite'],
      from: '2026-01-02', until: '2026-01-02', ownerIds: ['system-bootstrap'] };
    const preview = await ledger(filters);
    const full = await ledger(filters, false);
    assert.equal(preview.total, 12);
    assert.equal(preview.rows.length, 10);
    assert.equal(full.rows.length, 12);
    assert.equal(preview.rows[0].status, 'onsite');
    assert.deepEqual(preview.rows, full.rows.slice(0, 10));
    assert.equal(preview.revision, full.revision);
    assert.equal(full.limit, 500);
    assert.equal((await ledger({ ...filters, shelfIds: ['test-shelf'] })).total, 1);
    assert.equal((await ledger({ ...filters, from: '2026-01-01', until: '2026-01-01' })).total, 0);
    assert.equal((await ledger({ scope: 'filtered', search: '^CODE-1$', field: 'code', mode: 'pattern' })).total, 1);
    await assert.rejects(ledger({ scope: 'filtered', search: '[', mode: 'pattern' }), /INVALID_ARGUMENT/);
    await assert.rejects(ledger({ scope: 'filtered', from: '2026-02-30' }), /INVALID_ARGUMENT/);
    await pool.query("UPDATE senche.biz_sample SET name='变更后的样品' WHERE id='ledger-1'");
    assert.notEqual((await ledger(filters)).revision, preview.revision);
    await pool.query(`
      UPDATE senche.sys_role SET data_scope='SELF' WHERE id='super_admin';
      INSERT INTO senche.sys_user(id,name,status) VALUES ('other-owner','其他负责人','active');
      UPDATE senche.biz_sample SET owner_id='other-owner' WHERE id='ledger-2';
    `);
    assert.equal((await ledger({ scope: 'all' })).total, 11);
    assert.equal((await ledger({ scope: 'single', sampleId: 'ledger-2' })).total, 0);
    assert.ok(!(await options()).owners.some((item: { id: string }) => item.id === 'other-owner'));
    await pool.query(`
      INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        VALUES('ledger-instance','ledger-1','standard-sample-v1/1','active','{}',true,'N6B_PRICING_BOM');
      INSERT INTO senche.wf_task(id,instance_id,node_id,assignee_user_id,status)
        VALUES('ledger-blind','ledger-instance','N6B_PRICING_BOM','system-bootstrap','active');
    `);
    await pool.query(`INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
      VALUES('selection-ledger','ledger-3','standard-sample-v21/1','completed','{}',true,'END')`);
    const approved = await ledger({ scope: 'single', sampleId: 'ledger-3' }, false);
    assert.equal(approved.rows[0].selectionLabel, '已批准下单');
    const blindOptions = await options();
    assert.equal(blindOptions.blind,true);
    assert.deepEqual(blindOptions.owners,[]);
    await assert.rejects(ledger(filters), /FORBIDDEN/);
    await assert.rejects(ledger({ scope: 'filtered', search: '厂家', field: 'supplier', mode: 'pattern' }), /FORBIDDEN/);
    assert.equal((await ledger({ scope: 'filtered', search: '私有厂家' })).total, 0);
    assert.equal((await ledger({ scope: 'filtered', search: '私有品牌' })).total, 0);
    const single = await ledger({ scope: 'single', sampleId: 'ledger-1' }, false);
    assert.equal(single.total,1);
    assert.equal(single.rows[0].supplier,'');
    assert.equal(single.rows[0].currentOwner,'');
    await pool.query(`UPDATE senche.sys_user SET service_fields='{}' WHERE id='system-bootstrap'`);
    await assert.rejects(options(), /FORBIDDEN/);
    await assert.rejects(rpc('excel.ledger', {}), /FORBIDDEN/);
    await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id='system-bootstrap'");
    await assert.rejects(options(), /ACCOUNT_DISABLED/);
  });
});
