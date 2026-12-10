import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { dispatchAuth } from '@senche/warehouse/postgres/auth';
import { createPool, transaction } from '@senche/warehouse/postgres/database';
import { migrate } from '@senche/warehouse/postgres/migrate';
import { createApp } from '../src/main.js';

test(
  'HTTP governance revalidates the actor on retries and atomically audits existing-version writes',
  {
    skip: !process.env.PG_TEST_URL,
  },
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
      WX_BRIDGE_SIGNING_KEY: 'fixture-signing-secret'.repeat(3),
      WX_APP_ID: 'wx0d1335302a36aa18',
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
      const buyer = {
        name: '验收买手',
        phone: '13800000002',
        dept_id: 'root',
        preset_role_ids: ['external_buyer'],
      };
      assert.equal((await api('allowlist', 'POST', buyer)).status, 400);
      const key = 'allowlist-create-regression';
      const [first, again] = await Promise.all([
        api('allowlist', 'POST', buyer, key),
        api('allowlist', 'POST', buyer, key),
      ]);
      assert.equal(first.status, 201, JSON.stringify(first.body));
      assert.deepEqual(first, again);
      assert.equal(
        (await api('allowlist', 'POST', { ...buyer, name: '另一买手' }, key)).status,
        409,
      );
      const id = first.body.data.id as string;
      assert.equal(
        (
          await pool.query(
            "SELECT count(*)::int n FROM senche.sys_audit_log WHERE action='allowlist.create' AND object_id=$1",
            [id],
          )
        ).rows[0].n,
        1,
      );
      const list = await api('allowlist?page=1&pageSize=2&active=true', 'GET');
      assert.equal(list.status, 200);
      assert.equal(list.body.data.rows[0].id, id);
      assert.ok(!JSON.stringify(list.body).includes(buyer.phone));
      assert.equal(
        (
          await api(
            'allowlist/' + id,
            'PATCH',
            { version: 88, name: '过期版本' },
            'test-update-stale',
          )
        ).status,
        409,
      );
      const excel = createRequire(new URL('../../../tools/package.json', import.meta.url))(
        'exceljs',
      );
      const book = new excel.Workbook();
      const tab = book.addWorksheet('准入');
      tab.addRows([
        ['手机号', '姓名'],
        ['13800000002', '原买手'],
        ['+86 13800000003', '新买手'],
      ]);
      const batch = await api(
        'allowlist/batch-import',
        'POST',
        {
          dept_id: 'root',
          preset_role_ids: ['external_buyer'],
          format: 'xlsx',
          content: Buffer.from(await book.xlsx.writeBuffer()).toString('base64'),
        },
        'test-xlsx-import',
      );
      assert.equal(batch.status, 200, JSON.stringify(batch.body));
      assert.deepEqual(batch.body.data, { added: 1, duplicates: 1, errors: [] });
      const native = await transaction(pool, (tx) =>
        dispatchAuth(tx, 'auth.mpBindPhone', [{ code: 'fixture-only' }], {
          client: 'miniprogram',
          openId: 'trusted-fixture-rbac-buyer-01',
          phoneSecret: env.SENCHE_PHONE_BINDING_SECRET,
          getPhoneNumber: async () => ({ countryCode: '86', purePhoneNumber: buyer.phone }),
        }),
      );
      assert.ok(native?.ok);
      const bound = (await api('allowlist?search=' + buyer.phone, 'GET')).body.data.rows[0];
      assert.equal(bound.bind_status, 'bound');
      const edit = await api(
        'allowlist/' + id,
        'PATCH',
        {
          version: bound.version,
          name: '已分配',
          valid_from: '2020-01-01T00:00:00Z',
          expires_at: '2040-01-01T00:00:00Z',
          preset_role_ids: ['external_buyer'],
          sync_user: true,
        },
        'test-edit-presets-window',
      );
      assert.equal(edit.status, 200, JSON.stringify(edit.body));
      const unbind = await api(
        'allowlist/' + id + '/unbind-wechat',
        'POST',
        { version: edit.body.data.version },
        'test-unbind',
      );
      assert.equal(unbind.status, 200, JSON.stringify(unbind.body));
      const rebind = await api(
        'allowlist/' + id + '/rebind-phone',
        'POST',
        { phone: '13800000004', version: unbind.body.data.version },
        'test-rebind',
      );
      assert.equal(rebind.status, 200, JSON.stringify(rebind.body));
      const refreshed = (await api('allowlist?search=13800000004', 'GET')).body.data.rows[0];
      assert.equal(refreshed.bind_status, 'unbound');
      assert.equal(refreshed.id, bound.id);
      assert.equal(refreshed.phone_masked, '138****0004');
      const revoke = await api(
        'allowlist/' + id + '/revoke',
        'POST',
        { version: refreshed.version },
        'test-revoke-admission',
      );
      assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
      assert.equal(
        (await pool.query('SELECT active FROM senche.sys_mp_allowlist WHERE id=$1', [id])).rows[0]
          .active,
        false,
      );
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
            'protect-own-root-account',
          )
        ).status,
        403,
      );
      // A still-valid login must lose its management grant even on an idempotency cache hit.
      await pool.query(
        "UPDATE senche.sys_role_menu SET deleted_at=now() WHERE role_id='super_admin' AND menu_id='mp:allowlist:manage'",
      );
      assert.equal((await api('allowlist', 'POST', buyer, key)).status, 403);
      await pool.query(
        "UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE id='admin-ticket'",
      );
      assert.equal((await api('allowlist', 'GET')).status, 401);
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
