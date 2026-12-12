import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { createPool } from '@senche/database/database';
import { migrate, migrationDirectory } from '@senche/database/migrate';
import { sharedInvitationAdmin } from '@senche/database/shared-native-auth';
import { testWorkspaceId as workspace } from '@senche/scripts/fixtures/workspace.ts';
import { migrationStatement } from '@senche/scripts/migrate-shared.ts';
import { sharedReadiness } from '../src/shared-admin.js';

test(
  'service-role gateway checks release, issues private invitations and enforces permissions',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const admin = createPool({ DATABASE_URL: url.href });
    const db = 'v1_shared_admin_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    function denied(reply: Awaited<ReturnType<typeof sharedInvitationAdmin>>, code: string) {
      assert.equal(reply.ok, false);
      if (!reply.ok) assert.equal(reply.code, code);
    }
    const token = 'a'.repeat(64);
    const request: typeof fetch = async (endpoint, init) => {
      const route = new URL(String(endpoint)).pathname.split('/').at(-1);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-service');
      const body = String(init?.body);
      assert.equal(body.includes(token), false);
      const params = JSON.parse(body);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE service_role');
        const statement =
          route === 'senche_invitation_admin_v1'
            ? ([
                'SELECT public.senche_invitation_admin_v1($1,$2,$3,$4) AS result',
                [params.workspace, params.access_hash, params.operation, params.input],
              ] as const)
            : ([
                'SELECT public.senche_stage_one_ready_v1($1,$2) AS result',
                [params.workspace, JSON.stringify(params.required)],
              ] as const);
        if (route !== 'senche_invitation_admin_v1')
          assert.equal(route, 'senche_stage_one_ready_v1');
        const result = await client.query(statement[0], [...statement[1]]);
        await client.query('COMMIT');
        return Response.json(result.rows[0].result);
      } catch (error) {
        await client.query('ROLLBACK');
        const cause = error as { code: string; message: string };
        if (cause.code !== 'P0001') throw error;
        return Response.json({ code: cause.code, message: cause.message }, { status: 400 });
      } finally {
        client.release();
      }
    };
    try {
      await migrate(pool);
      for (const role of ['anon', 'authenticated', 'service_role'])
        if (!(await pool.query('SELECT FROM pg_roles WHERE rolname=$1', [role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      const directory = migrationDirectory(true);
      for (const name of (await readdir(directory))
        .filter((name) => /^\d+_[a-z_]+\.sql$/.test(name))
        .sort())
        await pool.query(
          migrationStatement({
            name: 'shared/' + name,
            sql: await readFile(new URL(name, directory), 'utf8'),
          }),
        );
      const required = (
        await pool.query<{ name: string; checksum: string }>(
          'SELECT name,checksum FROM senche.schema_migration',
        )
      ).rows.map(({ name, checksum }) => [name, checksum] as const);
      assert.equal(await sharedReadiness(workspace, 'test-service', required, request), false);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)', [
        workspace,
      ]);
      assert.equal(await sharedReadiness(workspace, 'test-service', required, request), true);
      assert.equal(
        await sharedReadiness(
          workspace,
          'test-service',
          [[required[0][0], 'bad-checksum']],
          request,
        ),
        false,
      );
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,client_scope,expires_at)
      VALUES('fixture','system-bootstrap',$1,'web',now()+interval '1 hour')`,
        [createHash('sha256').update(token).digest('hex')],
      );
      const call = (
        operation: 'create' | 'list' | 'revoke' | 'unbind',
        input: Record<string, unknown>,
      ) => sharedInvitationAdmin(operation, input, token, workspace, 'test-service', request);
      const created = await call('create', { user_id: 'system-bootstrap' });
      assert.equal(created.ok, true, JSON.stringify(created));
      const code = (created.data as { code: string }).code;
      assert.ok(code);
      const listed = await call('list', { user_id: 'system-bootstrap' });
      assert.equal(listed.ok, true);
      assert.equal((listed.data as { rows: unknown[] }).rows.length, 1);
      const persisted = await pool.query(
        'SELECT id,version,code_digest FROM senche.sys_user_invite WHERE user_id=$1',
        ['system-bootstrap'],
      );
      assert.equal(persisted.rows[0].code_digest.includes(code), false);
      const plaintext = await pool.query(
        'SELECT count(*)::int AS count FROM sys_user_invite WHERE CAST(row_to_json(sys_user_invite) AS text) LIKE $1',
        ['%' + code + '%'],
      );
      assert.equal(plaintext.rows[0].count, 0);
      const revoked = await call('revoke', {
        id: persisted.rows[0].id,
        version: persisted.rows[0].version,
      });
      assert.equal(revoked.ok, true, JSON.stringify(revoked));

      await pool.query(
        "INSERT INTO senche.sys_role(id,name,data_scope) VALUES('list_only','只读','ALL')",
      );
      await pool.query(
        "UPDATE senche.sys_user_role SET role_id='list_only' WHERE user_id='system-bootstrap'",
      );
      denied(await call('create', { user_id: 'system-bootstrap' }), 'FORBIDDEN');
      denied(await call('list', { user_id: 'system-bootstrap' }), 'FORBIDDEN');
      await pool.query(
        "UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='fixture'",
      );
      denied(await call('create', { user_id: 'system-bootstrap' }), 'SESSION_REVOKED');
      for (const role of ['anon', 'authenticated']) {
        const acl = await pool.query(
          `SELECT has_function_privilege($1,'public.senche_invitation_admin_v1(text,text,text,jsonb)','EXECUTE') allowed`,
          [role],
        );
        assert.equal(acl.rows[0].allowed, false);
      }
    } finally {
      await pool.end();
      await admin.query('DROP DATABASE ' + db);
      await admin.end();
    }
  },
);
