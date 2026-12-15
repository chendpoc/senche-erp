import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import test from 'node:test';
import { withIsolatedPg, createTestActor } from './helpers/postgres.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { migrate, migrationDirectory } from '../packages/database/src/migrate.ts';
import { transaction } from '../packages/database/src/database.ts';
import { dispatchRbac, loadPermissions, accessibleSampleIds } from '../packages/database/src/rbac.ts';
import { testWorkspaceId } from '../scripts/fixtures/workspace.ts';

test(
  '买手确认入库仅限本账号原有样品范围，双端可撤销，不能审核或转授',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    await withIsolatedPg(async (pool) => {
      await migrate(pool);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [testWorkspaceId]);
      const act = (operation: string, input: object, userId = 'system-bootstrap') =>
        transaction(pool, (tx) =>
          dispatchRbac(tx, createTestActor({ userId }), 'rbac.users.' + operation, input, ''),
        );
      for (const id of ['aa', 'bb']) {
        await act('create', {
          id,
          name: id,
          status: 'active',
          role_ids: ['internal_buyer'],
          dept_id: 'root',
        });
        await pool.query(
          "INSERT INTO senche.biz_sample(id,name,code,status,owner_id) VALUES($1,$1,$1,'open',$1)",
          [id],
        );
      }
      const check = async (enabled: boolean) =>
        transaction(pool, async (tx) => {
          for (const clientScope of ['web', 'miniprogram'] as const) {
            const permissions = await loadPermissions(tx, 'aa', clientScope);
            assert.equal(permissions.includes('inbound:confirm'), enabled);
            assert.ok(!permissions.includes('workflow:node:approve'));
            assert.ok(!(await loadPermissions(tx, 'bb', clientScope)).includes('inbound:confirm'));
            if (enabled)
              assert.deepEqual(
                await accessibleSampleIds(tx, { userId: 'aa', clientScope }, 'inbound:confirm'),
                ['aa'],
              );
            await tx.query("SELECT set_config('senche.client_scope',$1,true)", [clientScope]);
            const scope = await tx.query(
              "SELECT id FROM biz_sample s WHERE stage_sample_visible('aa',s,'inbound:confirm')",
            );
            assert.deepEqual(scope.rows, enabled ? [{ id: 'aa' }] : []);
          }
        });
      await check(false);
      const grant = { id: 'aa', version: 1, inbound_confirm: true };
      await assert.rejects(act('update', grant, 'aa'), { status: 403 });
      const granted = await act('update', grant);
      await check(true);
      await assert.rejects(act('update', { ...grant, id: 'bb' }, 'aa'), {
        status: 403,
      });
      const revoked = await act('update', {
        ...granted,
        inbound_confirm: false,
      });
      await check(false);
      for (const name of (await readdir(migrationDirectory(true)))
        .filter((n) => /^\d+_[a-z_]+\.sql$/.test(n))
        .sort())
        await pool.query(await sharedMigration(name));
      const access = 'a'.repeat(64);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,client_scope,token_digest,expires_at)
      VALUES('admin','system-bootstrap','web',$1,now()+interval '10 minutes')`,
        [access],
      );
      await pool.query("SELECT public.senche_stage_rbac_v1($1,$2,'users','update',$3,$4,$5)", [
        testWorkspaceId,
        access,
        { ...revoked, inbound_confirm: true },
        'grant-buyer',
        'b'.repeat(64),
      ]);
      await check(true);
      const identity = 'c'.repeat(64);
      const app = 'wx0d1335302a36aa18';
      await pool.query(
        "INSERT INTO senche.sys_user_identity(id,user_id,provider,appid,openid) VALUES('wx','aa','wechat_openid_sha256',$1,$2)",
        [app, identity],
      );
      const native = async () =>
        (
          await pool.query('SELECT senche.native_principal_v1($1,$2,$3,NULL) AS actor', [
            testWorkspaceId,
            app,
            identity,
          ])
        ).rows[0].actor.access.some((grant: { id: string }) => grant.id === 'inbound:confirm');
      assert.equal(await native(), true);
      const row = (await pool.query("SELECT j FROM senche.stage_rbac_rows('users') j WHERE j->>'id'='aa'"))
        .rows[0].j;
      assert.equal(row.inbound_confirm, true);
      const removed = await act('update', {
        id: 'aa',
        version: row.version,
        role_ids: ['external_buyer'],
      });
      await act('update', { ...removed, role_ids: ['internal_buyer'] });
      await check(false);
      assert.equal(await native(), false);
    });
  },
);
