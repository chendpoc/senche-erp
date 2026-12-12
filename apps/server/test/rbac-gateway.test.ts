import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { createPool } from '@senche/database/database';
import { migrate, migrationDirectory } from '@senche/database/migrate';
import { migrationStatement } from '@senche/scripts/migrate-shared.ts';
import { sharedRbac } from '../src/shared-rbac.module.js';

test(
  'shared RPC authenticates every governance command, scopes delegation, protects roots, retries safely and revokes users',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const ctl = createPool({ DATABASE_URL: url.href });
    const db = 'nest_shared_rbac_' + randomBytes(7).toString('hex');
    await ctl.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74',
      secret = 'shared-rbac-fixture'.repeat(3);
    const tokens = new Map<string, string>();
    const request: typeof fetch = async (endpoint, init) => {
      assert.ok(String(endpoint).endsWith('/senche_stage_rbac_v1'));
      const { workspace, resource, operation, input, access_hash, request_key, fingerprint } =
        JSON.parse(String(init?.body));
      assert.ok(!('password' in input));
      const conn = await pool.connect();
      try {
        await conn.query('BEGIN');
        await conn.query('SET LOCAL ROLE service_role');
        const { rows } = await conn.query(
          'SELECT public.senche_stage_rbac_v1($1,$2,$3,$4,$5,$6,$7) AS data',
          [workspace, access_hash, resource, operation, input, request_key, fingerprint],
        );
        await conn.query('COMMIT');
        return Response.json(rows[0].data);
      } catch (e) {
        await conn.query('ROLLBACK');
        const err = e as { code: string; message: string };
        if (err.code !== 'P0001') throw e;
        return Response.json({ code: err.code, message: err.message }, { status: 400 });
      } finally {
        conn.release();
      }
    };
    const act = (
      resource: Parameters<typeof sharedRbac>[0],
      op: string,
      input: unknown,
      key?: string,
      who = 'system-bootstrap',
    ) =>
      sharedRbac(
        resource,
        op,
        input,
        tokens.get(who)!,
        workspace,
        secret,
        'fake-test-key',
        key,
        request,
      );
    const ticket = async (who: string) => {
      const token = randomBytes(32).toString('hex');
      tokens.set(who, token);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,expires_at,client_scope,token_version)
      SELECT $1,id,$2,now()+interval '15 min','web',token_version FROM senche.sys_user WHERE id=$3`,
        [randomUUID(), createHash('sha256').update(token).digest('hex'), who],
      );
    };
    const success = (res: Awaited<ReturnType<typeof act>>) => {
      assert.ok(res.ok, JSON.stringify(res));
      return res.data as {
        id: string;
        version: number;
        rows: Record<string, unknown>[];
        canSetScope?: boolean;
      };
    };
    try {
      await migrate(pool);
      for (const role of ['service_role', 'anon', 'authenticated'])
        if (!(await ctl.query('select 1 from pg_roles where rolname=$1', [role])).rowCount)
          await ctl.query('CREATE ROLE ' + role);
      const dir = migrationDirectory(true);
      for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort())
        await pool.query(
          migrationStatement({
            name: 'shared/' + file,
            sql: await readFile(new URL(file, dir), 'utf8'),
          }),
        );
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES ($1)', [
        workspace,
      ]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await ticket('system-bootstrap');
      const allowed = await pool.query(
        "SELECT has_function_privilege('anon','public.senche_stage_rbac_v1(text,text,text,text,jsonb,text,text)','EXECUTE') anon",
      );
      assert.equal(allowed.rows[0].anon, false);
      const dep = { id: 'g', name: '小组', parent_id: 'root' };
      const created = success(await act('departments', 'create', dep, 'dept-new'));
      assert.deepEqual(success(await act('departments', 'create', dep, 'dept-new')), created);
      assert.deepEqual(
        (await act('departments', 'create', { ...dep, name: 'changed' }, 'dept-new')).ok,
        false,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS n FROM senche.sys_audit_log WHERE action='rbac.departments.create'",
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (await act('departments', 'update', { id: 'g', version: 1, parent_id: 'g' }, 'cycle')).ok,
        false,
      );
      success(
        await act(
          'menus',
          'create',
          { id: 'sample:test', name: '测试', type: 'action', parent_id: null, client_scope: 'web' },
          'menu',
        ),
      );
      const role = success(
        await act(
          'roles',
          'create',
          {
            id: 'governor',
            name: '人员管理员',
            menu_ids: ['sys:user:manage', 'sys:role:manage'],
            data_scope: 'CUSTOM',
            workspace_ids: [workspace],
          },
          'role',
        ),
      );
      success(
        await act(
          'users',
          'create',
          {
            id: 'governor',
            name: '用户编辑',
            dept_id: 'g',
            status: 'active',
            role_ids: [role.id],
            password: 'test-pass-word',
          },
          'user',
        ),
      );
      const rows = success(await act('users', 'list', {})).rows;
      assert.ok(rows.some((r) => r.id === 'governor'));
      assert.ok(!JSON.stringify(rows).includes('scrypt1'));
      await ticket('governor');
      const rootDisabled = await act(
        'users',
        'update',
        { id: 'system-bootstrap', version: 1, status: 'disabled' },
        'protected',
      );
      assert.equal(rootDisabled.ok, false);
      for (const cmd of [
        act(
          'users',
          'update',
          { id: 'system-bootstrap', version: 1, status: 'disabled' },
          'attack-root',
          'governor',
        ),
        act(
          'roles',
          'create',
          { id: 'admin2', name: '越权', menu_ids: ['sys:menu:manage'], data_scope: 'ALL' },
          'attack-scope',
          'governor',
        ),
      ])
        assert.equal((await cmd).ok, false);
      assert.equal(
        success(await act('roles', 'options', {}, undefined, 'governor')).canSetScope,
        false,
      );
      const reset = success(
        await act(
          'users',
          'resetPassword',
          { id: 'governor', version: 1, password: 'other-strong-pass' },
          'reset',
        ),
      );
      assert.equal(reset.version, 3);
      const stale = await act('roles', 'options', {}, undefined, 'governor');
      assert.ok(!stale.ok);
      assert.equal(stale.status, 401);
      const v = success(
        await act(
          'roles',
          'update',
          {
            id: role.id,
            version: role.version,
            data_scope: 'SELF',
            menu_ids: ['sample:list:view'],
          },
          'downgrade',
        ),
      );
      assert.equal(v.version, role.version + 1);
      success(await act('roles', 'delete', { id: role.id, version: v.version }, 'delete-role'));
      assert.ok(!success(await act('roles', 'list', {})).rows.some((r) => r.id === role.id));
    } finally {
      await pool.end();
      await ctl.query('DROP DATABASE ' + db);
      await ctl.end();
    }
  },
);
