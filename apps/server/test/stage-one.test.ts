import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { migrationStatement } from '@senche/scripts/migrate-shared-demo.ts';
import { createApp } from '../src/main.js';
import { createPool } from '@senche/warehouse/postgres/database';
import { provisionGatewayAdmin } from '@senche/warehouse/postgres/gateway';
import { migrate, migrationDirectory } from '@senche/warehouse/postgres/migrate';
import { signBridgeAssertion } from '@senche/warehouse/postgres/bridge';
import { challengeDigest, hashPassword, phoneNumberFields } from '@senche/warehouse/postgres/auth';
import { approvedDemoWorkspaceId } from '@senche/warehouse/postgres/rbac-access';

for (const gateway of [false, true])
  test(
    'Nest HTTP ' +
      (gateway ? 'shared gateway' : 'native PG') +
      ': readiness, admission and revocation',
    { skip: !process.env.PG_TEST_URL },
    async (t) => {
      const target = new URL(process.env.PG_TEST_URL!);
      const control = createPool({ DATABASE_URL: target.href });
      const db = 'nest_loop_' + randomUUID().replaceAll('-', '');
      await control.query('CREATE DATABASE ' + db);
      target.pathname = '/' + db;
      const pool = createPool({ DATABASE_URL: target.href });
      t.after(async () => {
        await pool.end();
        await control.query('DROP DATABASE ' + db);
        await control.end();
      });
      const phoneSecret = randomBytes(32).toString('hex');
      const signingKey = randomBytes(32).toString('hex');
      const origin = 'https://preview.example.test';
      const appid = 'wx0d1335302a36aa18';
      delete process.env.REDIS_URL;
      Object.assign(process.env, {
        DATABASE_URL: target.href,
        SENCHE_WORKSPACE_ID: approvedDemoWorkspaceId,
        SENCHE_PUBLIC_ORIGIN: origin,
        WX_APP_ID: appid,
        SENCHE_PHONE_BINDING_SECRET: phoneSecret,
        WX_BRIDGE_SIGNING_KEY: signingKey,
      });
      // Use the production transport and real gateway role without touching the live warehouse.
      const http = globalThis.fetch;
      if (gateway) {
        Object.assign(process.env, {
          CLOUDBASE_ENV_ID: 'combined-pony-d8g6eu28363d20b29',
          CLOUDBASE_API_KEY: 'fixture-gateway',
        });
        const routes: Record<string, string[]> = {
          senche_material_v1: [
            'workspace',
            'access_hash',
            'client',
            'operation',
            'input',
            'request_key',
            'fingerprint',
          ],
          senche_stage_one_ready_v1: ['workspace', 'required'],
          senche_mp_bridge_v1: [
            'workspace',
            'operation',
            'identity_hash',
            'union_hash',
            'phone_hash',
            'masked_phone',
            'access_hash',
            'refresh_hash',
            'jti',
            'issued_at',
            'expires_at',
          ],
          senche_stage_auth_v1: ['workspace', 'operation', 'input'],
          senche_web_session_v1: [
            'workspace',
            'operation',
            'presented_hash',
            'identity_hash',
            'new_access_hash',
            'new_refresh_hash',
          ],
          senche_allowlist_command_v1: [
            'workspace',
            'access_hash',
            'operation',
            'input',
            'request_key',
            'fingerprint',
          ],
        };
        globalThis.fetch = async (url, init) => {
          const endpoint = new URL(String(url));
          if (endpoint.hostname === '127.0.0.1') return http(url, init);
          assert.equal(
            endpoint.hostname,
            'combined-pony-d8g6eu28363d20b29.api.tcloudbasegateway.com',
          );
          assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-gateway');
          const name = endpoint.pathname.split('/').at(-1)!;
          assert.ok(Object.hasOwn(routes, name));
          const keys = routes[name],
            data = JSON.parse(String(init?.body));
          assert.deepEqual(Object.keys(data).sort(), [...keys].sort());
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            await client.query('SET LOCAL ROLE service_role');
            const out = await client.query(
              'SELECT public.' +
                name +
                '(' +
                keys.map((_, i) => '$' + (i + 1)).join(',') +
                ') AS data',
              keys.map((k) =>
                ['input', 'required'].includes(k) ? JSON.stringify(data[k]) : data[k],
              ),
            );
            await client.query('COMMIT');
            return Response.json(out.rows[0].data);
          } catch (e) {
            await client.query('ROLLBACK');
            const error = e as { code: string; message: string };
            return Response.json({ code: error.code, message: error.message }, { status: 400 });
          } finally {
            client.release();
          }
        };
      }
      const app = await createApp();
      try {
        await app.listen(0, '127.0.0.1');
        const base = await app.getUrl();
        async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
          const res = await fetch(base + '/api/' + path, {
            method: 'POST',
            headers: { origin, 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
          });
          return { res, body: await res.json() };
        }
        assert.equal((await fetch(base + '/api/health/live')).status, 200);
        assert.equal((await fetch(base + '/api/health/ready')).status, 503);
        await migrate(pool);
        if (gateway) {
          const dir = migrationDirectory(true);
          for (const file of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort())
            await pool.query(
              migrationStatement({
                name: 'shared/' + file,
                sql: await readFile(new URL(file, dir), 'utf8'),
              }),
            );
        }
        const admin = 'trusted-stage-one-administrator';
        const buyer = 'trusted-stage-one-external-buyer';
        const fields = phoneNumberFields('13800000001', phoneSecret);
        await provisionGatewayAdmin(
          pool,
          {
            identityDigest: createHash('sha256').update(admin).digest('hex'),
            phoneHmac: fields.phoneHmac,
            maskedPhone: fields.phoneMasked,
          },
          approvedDemoWorkspaceId,
        );
        assert.equal((await fetch(base + '/api/health/ready')).status, 200);
        assert.equal((await fetch(base + '/api-docs/')).status, 200);
        const adminPage = await fetch(base + '/mini/');
        assert.equal(adminPage.status, 200);
        assert.match(await adminPage.text(), /id="app"/);
        assert.equal((await fetch(base + '/mini/?asset=admin')).status, 200);
        assert.equal((await fetch(base + '/mini/?asset=admin-style')).status, 200);
        const login = (openid: string, phone: string) =>
          post('auth/wechat', {
            assertion: signBridgeAssertion(
              { operation: 'bind', openid, appid, phone_e164: '+86' + phone },
              signingKey,
            ),
          });
        const adminLogin = await login(admin, '13800000001');
        assert.equal(adminLogin.body.ok, true, JSON.stringify(adminLogin.body.code));
        const password = 'fixture-' + randomUUID();
        await pool.query(
          "UPDATE senche.sys_user SET username='stage-admin',password_hash=$1 WHERE id=$2",
          [await hashPassword(password), adminLogin.body.data.user.id],
        );
        const challenge = await post('auth/captcha', {});
        assert.match(challenge.body.data.image, /^data:image\/png;base64,/);
        const id = challenge.body.data.challengeId;
        await pool.query('UPDATE senche.sys_login_challenge SET answer_digest=$2 WHERE id=$1', [
          id,
          challengeDigest(id, '123456', phoneSecret),
        ]);
        const credentials = { account: 'stage-admin', password, challengeId: id, answer: '123456' };
        const logged = await post('auth/password', credentials);
        assert.ok(logged.body.ok, logged.body.code);
        assert.equal(logged.body.data.access_token, undefined);
        assert.equal((await post('auth/password', credentials)).body.code, 'INVALID_CAPTCHA');
        const code = await post(
          'auth/web-code',
          {},
          { authorization: 'Bearer ' + adminLogin.body.data.access_token },
        );
        assert.ok(code.body.data.token);
        const web = await post('auth/exchange', { code: code.body.data.token });
        const cookies = web.res.headers.getSetCookie();
        assert.ok(
          cookies.length &&
            cookies.every(
              (s) => /HttpOnly/i.test(s) && /Secure/i.test(s) && /SameSite=Strict/i.test(s),
            ),
        );
        const cookie = cookies.map((s) => s.split(';')[0]).join('; ');
        const admit = await post(
          'allowlist',
          {
            phone: '13800000002',
            dept_id: 'root',
            name: '外部买手',
            preset_role_ids: ['external_buyer'],
          },
          { cookie, 'x-idempotency-key': randomUUID() },
        );
        assert.equal(admit.body.ok, true, admit.body.code);
        const buyerLogin = await login(buyer, '13800000002');
        assert.equal(buyerLogin.body.ok, true, buyerLogin.body.code);
        const bearer = { authorization: 'Bearer ' + buyerLogin.body.data.access_token };
        assert.equal((await fetch(base + '/api/auth/me', { headers: bearer })).status, 200);
        Object.assign(process.env, {
          SENCHE_ATTACHMENT_BUCKET: 'fixtures-1234567890',
          SENCHE_ATTACHMENT_REGION: 'ap-shanghai',
          TENCENTCLOUD_SECRETID: 'fixture',
          TENCENTCLOUD_SECRETKEY: 'fixture',
          TENCENTCLOUD_SESSIONTOKEN: 'temporary',
        });
        const uploadHeaders = { ...bearer, 'x-idempotency-key': randomUUID() };
        const blob = { mime: 'image/jpeg', bytes: 1024 };
        const upload = await post('attachments/sign', blob, uploadHeaders);
        assert.ok(upload.body.ok, upload.body.code);
        const signed = new URL(upload.body.data.url);
        assert.equal(signed.hostname, 'fixtures-1234567890.cos.ap-shanghai.myqcloud.com');
        assert.equal(signed.pathname, '/' + upload.body.data.object_key);
        assert.match(signed.searchParams.get('q-header-list') ?? '', /content-length/);
        assert.equal(
          (await post('attachments/sign', blob, uploadHeaders)).body.data.object_key,
          upload.body.data.object_key,
        );
        assert.equal(
          (await post('attachments/sign', { ...blob, bytes: 32 }, uploadHeaders)).res.status,
          409,
        );
        for (const [resource, fields] of [
          ['suppliers', { id: 'http-factory', name: 'Factory' }],
          ['categories', { id: 'http-cat', name: 'HTTP', codePrefix: 'HTTP' }],
          ['shelves', { id: 'http-shelf', code: 'HTTP', name: 'Shelf' }],
        ] as const) {
          const created = await post('master/' + resource, fields, {
            cookie,
            'x-idempotency-key': randomUUID(),
          });
          assert.ok(created.body.ok, resource + ': ' + created.body.code);
        }
        const sample = await post(
          'samples',
          {
            name: 'HTTP sample',
            categoryId: 'http-cat',
            supplierId: 'http-factory',
            deliveryMode: 'onsite',
            material: { quantity: 2, productImages: [upload.body.data.object_key] },
          },
          { ...bearer, 'x-idempotency-key': randomUUID() },
        );
        assert.ok(sample.body.ok, sample.body.code);
        const sampleId = sample.body.data.id;
        const receiptKey = 'receive:http';
        const receipt = await post(
          'inbound/receipts',
          { sampleId, quantity: 2 },
          { cookie, 'x-idempotency-key': receiptKey },
        );
        assert.ok(receipt.body.ok, receipt.body.code);
        const operation = await fetch(base + '/api/operations/' + encodeURIComponent(receiptKey), {
          headers: { cookie },
        });
        assert.equal(operation.status, 200);
        const operationBody = await operation.json();
        assert.equal(operationBody.data.status, 'found');
        assert.equal(operationBody.data.result.id, receipt.body.data.id);
        const otherActor = await fetch(base + '/api/operations/' + encodeURIComponent(receiptKey), {
          headers: bearer,
        });
        assert.equal((await otherActor.json()).data.status, 'absent');
        const detail = async () =>
          (await (await fetch(base + '/api/samples/' + sampleId, { headers: bearer })).json()).data;
        assert.equal((await detail()).status, 'pending');
        assert.equal((await detail()).reconciliation, undefined);
        assert.equal((await detail()).shelfId, null);
        assert.equal((await detail()).verified, false);
        const confirm = { receiptBatchId: receipt.body.data.id, version: 1, shelfId: 'http-shelf' };
        const confirmHeaders = { cookie, 'x-idempotency-key': randomUUID() };
        const confirmed = await post('inbound/confirm', confirm, confirmHeaders);
        assert.ok(confirmed.body.ok, confirmed.body.code);
        assert.deepEqual(
          (await post('inbound/confirm', confirm, confirmHeaders)).body,
          confirmed.body,
        );
        assert.equal((await detail()).status, 'stored');
        assert.equal((await detail()).shelfId, 'http-shelf');
        const updated = await fetch(base + '/api/samples/' + sampleId, {
          method: 'PATCH',
          headers: {
            origin,
            cookie,
            'content-type': 'application/json',
            'x-idempotency-key': randomUUID(),
          },
          body: JSON.stringify({
            version: (await detail()).version,
            status: 'sealed',
            tags: ['重点'],
            verified: true,
          }),
        });
        assert.equal(updated.status, 200, await updated.text());
        const sealed = await detail();
        assert.equal(sealed.status, 'sealed');
        assert.deepEqual(sealed.tags, ['重点', '已核实']);
        assert.equal(sealed.verified, true);
        const scanned = await fetch(
          base + '/api/qrcode/resolve?code=' + encodeURIComponent(sealed.productCode),
          {
            headers: { cookie },
          },
        );
        assert.equal(scanned.status, 200);
        assert.equal((await scanned.json()).data.sample.verified, true);
        const audited = await fetch(
          base + '/api/audit?action=samples.update&objectId=' + sampleId,
          {
            headers: { cookie },
          },
        );
        assert.equal(audited.status, 200);
        const auditRows = (await audited.json()).data.rows;
        assert.deepEqual(auditRows[0].detail.fields, ['status', 'tags', 'verified']);
        const list = await fetch(base + '/api/allowlist?search=13800000002', {
          headers: { cookie },
        });
        const {
          data: { rows },
        } = await list.json();
        assert.equal(rows.length, 1);
        const revoke = await post(
          'allowlist/' + rows[0].id + '/revoke',
          { version: rows[0].version },
          { cookie, 'x-idempotency-key': randomUUID() },
        );
        assert.equal(revoke.body.ok, true, revoke.body.code);
        const denied = await fetch(base + '/api/auth/me', { headers: bearer });
        assert.equal(denied.status, 401);
        assert.equal((await denied.json()).code, 'SESSION_REVOKED');
      } finally {
        await app.close();
        globalThis.fetch = http;
        delete process.env.CLOUDBASE_ENV_ID;
        delete process.env.CLOUDBASE_API_KEY;
      }
    },
  );
