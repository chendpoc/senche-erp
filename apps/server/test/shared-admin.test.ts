import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { createPool } from '@senche/warehouse/postgres/database';
import { migrate, migrationDirectory } from '@senche/warehouse/postgres/migrate';
import { approvedDemoWorkspaceId as workspace } from '@senche/warehouse/postgres/rbac-access';
import { migrationStatement } from '@senche/scripts/migrate-shared-demo.ts';
import { sharedAllowlist, sharedReadiness } from '../src/shared-admin.js';

test(
  'service-role gateway checks release, admits via password-only principal, deduplicates parallel writes and rejects revoked retries',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const admin = createPool({ DATABASE_URL: url.href });
    const db = 'v1_shared_admin_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    function denied(reply: Awaited<ReturnType<typeof sharedAllowlist>>, code: string) {
      assert.equal(reply.ok, false);
      if (!reply.ok) assert.equal(reply.code, code);
    }
    const token = 'a'.repeat(64);
    const phone = '13800001234';
    const secret = 'test-shared-admin-'.repeat(3);
    const request: typeof fetch = async (endpoint, init) => {
      const route = new URL(String(endpoint)).pathname.split('/').at(-1);
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer test-service');
      const body = String(init?.body);
      assert.ok(!body.includes(token) && !body.includes(phone));
      const p = JSON.parse(body);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SET LOCAL ROLE service_role');
        const stmt =
          route === 'senche_allowlist_command_v1'
            ? ([
                'SELECT public.senche_allowlist_command_v1($1,$2,$3,$4,$5,$6) AS result',
                [p.workspace, p.access_hash, p.operation, p.input, p.request_key, p.fingerprint],
              ] as const)
            : ([
                'SELECT public.senche_stage_one_ready_v1($1,$2) AS result',
                [p.workspace, JSON.stringify(p.required)],
              ] as const);
        if (route !== 'senche_allowlist_command_v1')
          assert.equal(route, 'senche_stage_one_ready_v1');
        const res = await client.query(stmt[0], [...stmt[1]]);
        await client.query('COMMIT');
        return Response.json(res.rows[0].result);
      } catch (err) {
        await client.query('ROLLBACK');
        const e = err as { code: string; message: string };
        if (e.code !== 'P0001') throw err;
        return Response.json({ code: e.code, message: e.message }, { status: 400 });
      } finally {
        client.release();
      }
    };
    try {
      await migrate(pool);
      for (const role of ['anon', 'authenticated', 'service_role'])
        if (!(await pool.query('SELECT FROM pg_roles WHERE rolname=$1', [role])).rowCount)
          await pool.query('CREATE ROLE ' + role);
      const dir = migrationDirectory(true);
      for (const name of (await readdir(dir))
        .filter((name) => /^\d+_[a-z_]+\.sql$/.test(name))
        .sort())
        await pool.query(
          migrationStatement({
            name: 'shared/' + name,
            sql: await readFile(new URL(name, dir), 'utf8'),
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
      const call = (op: string, input: unknown, k?: string) =>
        sharedAllowlist(
          'allowlist.' + op,
          input,
          token,
          workspace,
          secret,
          'test-service',
          k,
          request,
        );
      const input = {
        phone,
        dept_id: 'root',
        preset_role_ids: ['external_buyer'],
        name: '测试买手',
      };
      const key = randomUUID();
      const simultaneous = await Promise.all(
        Array.from({ length: 4 }, () => call('create', input, key)),
      );
      assert.equal(simultaneous[0].ok, true, JSON.stringify(simultaneous));
      for (const r of simultaneous) assert.deepEqual(r, simultaneous[0]);
      assert.deepEqual(await call('create', { ...input, name: '另一个买手' }, key), {
        ok: false,
        status: 409,
        code: 'IDEMPOTENCY_CONFLICT',
        message: '同一请求编号的内容已变化',
      });
      denied(await call('create', input), 'INVALID_IDEMPOTENCY_KEY');
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int n FROM senche.sys_audit_log WHERE action='allowlist.create'",
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (await pool.query('SELECT count(*)::int n FROM senche.sys_idempotency_key')).rows[0].n,
        1,
      );
      assert.equal((await call('list', {})).ok, true);
      await pool.query(
        "INSERT INTO senche.sys_role(id,name,data_scope) VALUES('list_only','名单查看','ALL')",
      );
      await pool.query(
        "INSERT INTO senche.sys_role_menu(id,role_id,menu_id) VALUES('list/view','list_only','mp:allowlist:view')",
      );
      await pool.query(
        "UPDATE senche.sys_user_role SET role_id='list_only' WHERE user_id='system-bootstrap'",
      );
      assert.equal((await call('list', {})).ok, true);
      denied(await call('options', {}), 'FORBIDDEN');
      denied(await call('create', input, key), 'FORBIDDEN');
      await pool.query(
        "UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='fixture'",
      );
      denied(await call('create', input, key), 'SESSION_REVOKED');
      for (const role of ['anon', 'authenticated']) {
        const acl = await pool.query(
          `SELECT has_function_privilege($1,'public.senche_allowlist_command_v1(text,text,text,jsonb,text,text)','EXECUTE') allowed`,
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
