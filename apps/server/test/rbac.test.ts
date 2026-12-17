import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPool } from '@senche/database/database';
import { migrate } from '@senche/database/migrate';
import { createApp } from '../src/main.js';

test(
  'HTTP governance revalidates actors, versions, invitations and revoked grants',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'nest_rbac_' + randomBytes(7).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const origin = 'https://erp.example.test';
    const access = randomBytes(32).toString('hex');
    const env = {
      DATABASE_URL: url.href,
      SENCHE_WORKSPACE_ID: workspace,
      SENCHE_PUBLIC_ORIGIN: origin,
      SENCHE_PHONE_BINDING_SECRET: 'fixture-admission-secret'.repeat(3),
    };
    const old = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
    let app: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      await migrate(pool);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [
        workspace,
      ]);
      await pool.query("UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap'");
      await pool.query(
        `INSERT INTO senche.sys_user_access_token(id,user_id,token_digest,expires_at,client_scope,token_version)
      SELECT 'admin-ticket',id,$1,now()+interval '15 minutes','web',token_version FROM senche.sys_user WHERE id='system-bootstrap'`,
        [createHash('sha256').update(access).digest('hex')],
      );
      Object.assign(process.env, env);
      app = await createApp();
      await app.listen(0, '127.0.0.1');
      const base = (await app.getUrl()) + '/api/';
      const api = async (path: string, method: string, body?: unknown, key?: string) => {
        const response = await fetch(base + path, {
          method,
          headers: {
            origin,
            'content-type': 'application/json',
            cookie: 'senche_access=' + access,
            ...(key ? { 'x-idempotency-key': key } : {}),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      };
      const preset = { roles: ['internal_buyer'] };
      for (const invalid of [
        { dept_id: 'root' },
        { roles: ['external_buyer', 'internal_buyer'] },
        { maxUses: 0 },
        { maxUses: 11 },
        { minutes: 1441 },
        { minutes: 1.5 },
      ]) {
        assert.equal(
          (await api('auth/member-invites', 'POST', { ...preset, ...invalid })).status,
          400,
        );
      }
      const groupInvitation = await api('auth/member-invites', 'POST', preset);
      assert.equal(groupInvitation.status, 200, JSON.stringify(groupInvitation.body));
      const { code, max_uses, expires_at, created_at } = groupInvitation.body.data;
      assert.match(code, /^[2-9A-HJ-NP-Z]{12}$/);
      assert.equal(max_uses, 1);
      assert.equal(Date.parse(expires_at) - Date.parse(created_at), 600000);
      const joined = await fetch(base + 'auth/join', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ code, account: 'new-buyer', password: 'fixture-password' }),
      });
      const result = await joined.json();
      assert.equal(joined.status, 200, JSON.stringify(result));
      assert.deepEqual(result.data.roleIds, ['internal_buyer']);
      assert.equal(result.data.access_token, undefined);
      const cookies = joined.headers.getSetCookie();
      assert.equal(cookies.length, 2);
      for (const cookie of cookies) assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/i);
      const me = await fetch(base + 'auth/me', {
        headers: { cookie: cookies.map((c) => c.split(';')[0]).join('; ') },
      });
      assert.equal(me.status, 200);
      assert.equal((await me.json()).data.userId, result.data.user.id);
      const groupList = await api('auth/member-invites', 'GET');
      assert.equal(groupList.body.data.rows[0].state, '已用完');
      assert.equal(groupList.body.data.rows[0].code, undefined);
      const userId = 'buyer-http';
      const buyer = {
        id: userId,
        name: '验收买手',
        username: 'buyer-http',
        password: 'fixture-password',
        dept_id: 'root',
        status: 'active',
        role_ids: ['external_buyer'],
      };
      assert.equal((await api('rbac/users', 'POST', buyer)).status, 400);
      const key = 'user-create-regression';
      const [first, again] = await Promise.all([
        api('rbac/users', 'POST', buyer, key),
        api('rbac/users', 'POST', buyer, key),
      ]);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.deepEqual(first, again);
      assert.equal(
        (await api('rbac/users', 'POST', { ...buyer, name: '另一买手' }, key)).status,
        409,
      );
      assert.equal(first.body.data.id, userId);
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int n FROM senche.sys_audit_log WHERE action='rbac.users.create' AND object_id=$1",
            [userId],
          )
        ).rows[0].n,
        1,
      );
      assert.equal(
        (
          await api(
            'rbac/users/' + userId,
            'PATCH',
            { version: 88, name: '过期版本' },
            'stale-user',
          )
        ).status,
        409,
      );

      const invitation = await api(`rbac/users/${userId}/invitations`, 'POST', {}, 'invite-create');
      assert.equal(invitation.status, 200, JSON.stringify(invitation.body));
      assert.ok(invitation.body.data.code);
      const inviteId = invitation.body.data.id;
      const listed = await api(`rbac/users/${userId}/invitations`, 'GET');
      assert.equal(listed.status, 200);
      assert.equal(JSON.stringify(listed.body).includes(invitation.body.data.code), false);
      assert.equal(JSON.stringify(listed.body).includes('code_digest'), false);
      const revoked = await api(
        `rbac/invitations/${inviteId}/revoke`,
        'POST',
        { version: 1 },
        'invite-revoke',
      );
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
      const unbound = await api(
        `rbac/users/${userId}/unbind-wechat`,
        'POST',
        { version: 1 },
        'user-unbind',
      );
      assert.equal(unbound.status, 200, JSON.stringify(unbound.body));

      const created = await api(
        'rbac/menus',
        'POST',
        { id: 'test:review:manage', name: '审查', client_scope: 'web', type: 'F', parent_id: null },
        'menu-create-regression',
      );
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const menus = await api('rbac/menus?pageSize=200', 'GET');
      assert.equal(
        menus.body.data.rows.find((row: { id: string }) => row.id === 'test:review:manage')?.type,
        'F',
      );
      const {
        rows: [admin],
      } = await pool.query("SELECT version FROM senche.sys_user WHERE id='system-bootstrap'");
      assert.equal(
        (
          await api(
            'rbac/users/system-bootstrap',
            'PATCH',
            { version: admin.version, status: 'disabled' },
            'protect-root',
          )
        ).status,
        403,
      );
      await pool.query(
        "UPDATE senche.sys_role_menu SET deleted_at=now() WHERE role_id='super_admin' AND menu_id='sys:user:manage'",
      );
      assert.equal(
        (await api(`rbac/users/${userId}/invitations`, 'POST', {}, 'denied-invite')).status,
        403,
      );
      await pool.query(
        "UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='admin-ticket'",
      );
      assert.equal((await api('rbac/users', 'GET')).status, 401);
    } finally {
      await app?.close();
      for (const [key, value] of Object.entries(old)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  },
);
