import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { productionTarget } from '../packages/constants/src/target.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { nativeIdentityDigest } from '../packages/database/src/native-auth.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';
import { withIsolatedPg } from './helpers/postgres.ts';
import { sharedMigration } from './helpers/shared-migration.ts';

test('mini writes bind to the current principal and return an authorized revision', {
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
    const identity = nativeIdentityDigest(appId, 'fixture-mini-submit-admin');
    await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)', [workspace]);
    await pool.query(`UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
      INSERT INTO senche.biz_sample(id,code,name,status) VALUES('s1','S01','样品','draft');
      UPDATE senche.dossier_state SET enabled=true;
      SELECT senche.dossier_seed()`);
    await pool.query(`INSERT INTO senche.sys_user_identity(id,user_id,provider,appid,openid)
      VALUES ('binding','system-bootstrap','wechat_openid_sha256',$1,$2)`, [appId,identity]);
    const scope = { id: workspace, memberId: 'system-bootstrap', accountId: 'system-bootstrap' };
    for (const field of Object.keys(scope)) {
      await assert.rejects(pool.query(
        "SELECT public.senche_native_material_v1($1,$2,$3,'samples.create',$4,$5,$6)",
        [workspace,appId,identity,{ submitScope: { ...scope, [field]: 'other' } },'create-1','a'.repeat(64)],
      ), /SESSION_REVOKED/);
    }
    const write = async (key: string) => (await pool.query(
      "SELECT public.senche_dossier_v1($1,$2,'miniprogram',$3,'s1',$4,$5) AS data",
      [workspace,identity,appId,{ op: 'qa', value: '通过', template: 1, version: 1, revision: 1, returnRecord: true },key],
    )).rows[0].data;
    const first = await write('record-1');
    assert.equal(first.record.revision, 2);
    assert.equal(first.record.decisions.qa, '通过');
    assert.equal((await write('record-1')).record.revision, 2);
    await assert.rejects(write('record-2'), /VERSION_CONFLICT/);
  });
});
