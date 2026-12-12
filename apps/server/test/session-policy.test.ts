import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomUUID } from 'node:crypto';
import type { Response } from 'express';
import { readFile } from 'node:fs/promises';
import { webSession } from '../src/auth.module.js';
import { createPool, transaction } from '@senche/database/database';
import { executableMigrationSql, migrate } from '@senche/database/migrate';
import { sharedWebSession } from '@senche/database/shared-web-session';
import { dispatchAuth } from '@senche/database/auth';
import { sharedAuth } from '../src/shared-auth.js';
import type { Runtime } from '../src/runtime.js';

async function sharedMigration(name: string) {
  return executableMigrationSql(
    await readFile(
      new URL('../../../packages/database/src/shared-sql/' + name, import.meta.url),
      'utf8',
    ),
  );
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

async function withIsolatedPg(run: (pool: ReturnType<typeof createPool>) => Promise<void>) {
  const url = new URL(process.env.PG_TEST_URL!);
  const database = 'server_session_' + randomUUID().replaceAll('-', '');
  const control = createPool({ DATABASE_URL: url.href });
  try {
    await control.query('CREATE DATABASE ' + database);
    url.pathname = '/' + database;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await run(pool);
    } finally {
      await pool.end();
    }
    await control.query('DROP DATABASE ' + database);
  } finally {
    await control.end();
  }
}

test('web cookies use non-default access and refresh policy values', () => {
  const cookies: Record<string, { value: string; maxAge: number }> = {};
  const response = {
    cookie(name: string, value: string, options: { maxAge: number }) {
      cookies[name] = { value, maxAge: options.maxAge };
    },
  } as unknown as Response;
  const result = webSession(response, {
    access_token: 'a'.repeat(64),
    refresh_token: 'b'.repeat(64),
    expires_in: 1234,
    refresh_expires_in: 5678,
    user: { id: 'admin' },
  });
  assert.equal(cookies.senche_access.maxAge, 1234_000);
  assert.equal(cookies.senche_refresh.maxAge, 5678_000);
  assert.deepEqual(result, {
    ok: true,
    data: { expires_in: 1234, refresh_expires_in: 5678, user: { id: 'admin' } },
  });
});

test(
  'refresh-only logout and refresh/logout races cannot restore a session',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (pool) => {
      await migrate(pool);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      const access = 'a'.repeat(64);
      const refresh = 'b'.repeat(64);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version)
      VALUES('ticket','system-bootstrap',$1,$2,now()-interval '1 hour',now()+interval '1 day','web',1)`,
        [digest(access), digest(refresh)],
      );
      const logout = await transaction(pool, (tx) =>
        dispatchAuth(tx, 'webLogout', [], { client: 'web', refreshToken: refresh }),
      );
      assert.equal(logout?.ok, true);
      assert.equal(
        (await pool.query("SELECT token_version FROM senche.sys_user WHERE id='system-bootstrap'"))
          .rows[0].token_version,
        2,
      );
      const refreshed = await transaction(pool, (tx) =>
        dispatchAuth(tx, 'auth.refresh', [], { client: 'web', refreshToken: refresh }),
      );
      assert.equal(refreshed?.ok, false);
      assert.equal(refreshed?.code, 'UNAUTHORIZED');

      const nextAccess = 'c'.repeat(64);
      const nextRefresh = 'd'.repeat(64);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version)
      VALUES('next','system-bootstrap',$1,$2,now()+interval '1 hour',now()+interval '1 day','web',2)`,
        [digest(nextAccess), digest(nextRefresh)],
      );
      await Promise.all([
        transaction(pool, (tx) =>
          dispatchAuth(tx, 'auth.refresh', [], { client: 'web', refreshToken: nextRefresh }),
        ),
        transaction(pool, (tx) =>
          dispatchAuth(tx, 'webLogout', [], { client: 'web', refreshToken: nextRefresh }),
        ),
      ]);
      assert.equal(
        (await pool.query("SELECT token_version FROM senche.sys_user WHERE id='system-bootstrap'"))
          .rows[0].token_version,
        3,
      );
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM senche.sys_user_access_token WHERE client_scope='web' AND revoked_at IS NULL",
          )
        ).rows[0].count,
        0,
      );
    });
  },
);

test(
  'shared refresh-only logout revokes the user session and prevents refresh recovery',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    await withIsolatedPg(async (pool) => {
      await migrate(pool);
      for (const name of [
        '102_mp_warehouse_read.sql',
        '103_web_session.sql',
        '105_mp_create.sql',
        '106_web_snapshot.sql',
        '115_workspace_authority.sql',
        '116_native_invitations.sql',
      ]) {
        await pool.query(await sharedMigration(name));
      }
      const workspace = '65bfcd63b4754c74';
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [
        workspace,
      ]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      const access = 'e'.repeat(64);
      const refresh = 'f'.repeat(64);
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,refresh_digest,expires_at,refresh_expires_at,client_scope,token_version)
        VALUES('shared-ticket','system-bootstrap',$1,$2,now()-interval '1 hour',now()+interval '1 day','web',1)`,
        [digest(access), digest(refresh)],
      );
      const request: typeof fetch = async (target, options) => {
        const name = String(target).split('/').at(-1);
        const input = JSON.parse(String(options?.body));
        try {
          const result =
            name === 'senche_web_logout_v1'
              ? await pool.query('SELECT public.senche_web_logout_v1($1,$2) AS data', [
                  input.workspace,
                  input.presented_hash,
                ])
              : await pool.query('SELECT public.senche_web_session_v1($1,$2,$3,$4,$5,$6) AS data', [
                  input.workspace,
                  input.operation,
                  input.presented_hash,
                  input.identity_hash,
                  input.new_access_hash,
                  input.new_refresh_hash,
                ]);
          return Response.json(result.rows[0].data);
        } catch (cause) {
          const error = cause as { code: string; message: string };
          return Response.json({ code: error.code, message: error.message }, { status: 400 });
        }
      };
      const runtime = {
        workspace,
        shared: { apiKey: 'fixture-key', request },
      } as unknown as Runtime;
      await sharedAuth(runtime, 'logout', { client: 'web', token: refresh });
      assert.equal(
        (await pool.query("SELECT token_version FROM senche.sys_user WHERE id='system-bootstrap'"))
          .rows[0].token_version,
        2,
      );
      const recovered = await sharedWebSession(
        'auth.refresh',
        { client: 'web', refreshToken: refresh },
        workspace,
        'fixture-key',
        request,
      );
      assert.equal(recovered.ok, false);
      assert.equal(recovered.code, 'UNAUTHORIZED');
    });
  },
);
