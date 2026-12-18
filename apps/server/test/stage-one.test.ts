import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import { migrationStatement } from '@senche/scripts/migrate-shared.ts';
import { AuthError } from '@senche/database/auth';
import { StageTwoService } from '../src/stage-two.service.js';
import { createApp } from '../src/main.js';
import { createPool, transaction } from '@senche/database/database';
import { invitationAdmin, nativeAuth } from '@senche/database/native-auth';
import type { NativeStorage } from '../src/native-storage.js';
import { provisionGatewayAdmin } from '@senche/database/gateway';
import { migrate, migrationDirectory } from '@senche/database/migrate';
import { hashPassword, phoneNumberFields } from '@senche/database/auth';
import { testWorkspaceId } from '@senche/scripts/fixtures/workspace.ts';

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
        console.error('stage-one database teardown start', gateway);
        await pool.end();
        await control.query('DROP DATABASE ' + db);
        await control.end();
        console.error('stage-one database teardown end', gateway);
      });
      const phoneSecret = randomBytes(32).toString('hex');
      const origin = 'https://preview.example.test';
      const appid = 'wx0d1335302a36aa18';
      delete process.env.REDIS_URL;
      Object.assign(process.env, {
        DATABASE_URL: target.href,
        SENCHE_WORKSPACE_ID: testWorkspaceId,
        SENCHE_PUBLIC_ORIGIN: origin,
        WX_APP_ID: appid,
        SENCHE_PHONE_BINDING_SECRET: phoneSecret,
        SENCHE_WAREHOUSE_SIGNING_KEY: randomBytes(32).toString('hex'),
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
          senche_native_auth_v1: [
            'workspace',
            'operation',
            'app_id',
            'identity_hash',
            'union_hash',
            'code_digest',
          ],
          senche_stage_auth_v1: ['workspace', 'operation', 'input'],
          senche_password_login_v1: ['workspace', 'operation', 'input'],
          senche_web_session_v1: [
            'workspace',
            'operation',
            'presented_hash',
            'identity_hash',
            'new_access_hash',
            'new_refresh_hash',
          ],
          senche_invitation_admin_v1: ['workspace', 'access_hash', 'operation', 'input'],
          senche_web_logout_v1: ['workspace', 'presented_hash'],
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
      const files = new Set<string>();
      let uploads = 0;
      let removals = 0;
      const service = app.get(StageTwoService);
      const run = service.run.bind(service);
      let completeFault: 'once' | 'unknown' | 'rejected' | undefined;
      service.run = async (...args) => {
        if (args[1] !== 'uploads.complete' || !completeFault) return run(...args);
        if (completeFault === 'rejected')
          throw new AuthError('INVALID_ARGUMENT', 'test rejected completion', 400);
        await run(...args);
        if (completeFault === 'once') completeFault = undefined;
        throw new AuthError('UNAVAILABLE', 'test lost response after commit', 503);
      };
      const storage: NativeStorage = {
        read: async (id) => {
          assert.ok(files.has(id));
          return Buffer.from([0xff, 0xd8, 0xff, 1]);
        },
        upload: async (path) => {
          const fileId = 'cloud://fixtures/' + path;
          uploads += 1;
          files.add(fileId);
          return fileId;
        },
        temporaryUrl: async (fileId) => 'https://fixtures.invalid/' + encodeURIComponent(fileId),
        remove: async (fileId) => {
          removals += 1;
          files.delete(fileId);
        },
      };
      app.get('SENCHE_RUNTIME').nativeStorage = storage;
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
          testWorkspaceId,
        );
        assert.equal((await fetch(base + '/api/health/ready')).status, 200);
        assert.equal((await fetch(base + '/api-docs/')).status, 200);
        const adminPage = await fetch(base + '/mini/');
        assert.equal(adminPage.status, 200);
        assert.match(await adminPage.text(), /id="app"/);
        assert.equal((await fetch(base + '/mini/?asset=admin')).status, 200);
        assert.equal((await fetch(base + '/mini/?asset=admin-style')).status, 200);
        async function login(openid: string) {
          const userId = openid === admin ? 'system-bootstrap' : 'buyer-user';
          const code = await transaction(pool, async (tx) => {
            if (userId === 'system-bootstrap')
              await tx.query(
                'UPDATE sys_user_identity SET deleted_at=clock_timestamp() WHERE user_id=$1 AND appid IS NULL',
                [userId],
              );
            if (userId === 'buyer-user') {
              await tx.query(
                "INSERT INTO sys_user(id,name,dept_id,status) VALUES('buyer-user','Buyer','root','active') ON CONFLICT(id) DO NOTHING",
              );
              await tx.query(
                "INSERT INTO sys_user_role(id,user_id,role_id) VALUES('buyer-role','buyer-user','external_buyer') ON CONFLICT(user_id,role_id) DO NOTHING",
              );
            }
            const invitation = await invitationAdmin(
              tx,
              { userId: 'system-bootstrap', clientScope: 'web' },
              'create',
              { user_id: userId },
              testWorkspaceId,
            );
            const redeemed = await nativeAuth(
              tx,
              'auth.inviteRedeem',
              [invitation.code],
              { client: 'miniprogram', appId: appid, openId: openid },
              testWorkspaceId,
            );
            assert.equal(redeemed.ok, true, JSON.stringify(redeemed));
            const issued = await nativeAuth(
              tx,
              'issueWebLogin',
              [],
              { client: 'miniprogram', appId: appid, openId: openid },
              testWorkspaceId,
            );
            assert.equal(issued.ok, true, JSON.stringify(issued));
            return issued.data.token;
          });
          const response = await post('auth/exchange', { code });
          const cookies = response.res.headers.getSetCookie();
          const access = cookies
            .find((value) => value.startsWith('senche_access='))
            ?.split(';')[0]
            .split('=')[1];
          assert.ok(access);
          return {
            ...response,
            body: { ...response.body, data: { ...response.body.data, access_token: access } },
          };
        }
        const adminLogin = await login(admin);
        assert.equal(adminLogin.body.ok, true, JSON.stringify(adminLogin.body.code));
        const password = 'fixture-' + randomUUID();
        await pool.query(
          "UPDATE senche.sys_user SET username='stage-admin',password_hash=$1 WHERE id=$2",
          [await hashPassword(password), adminLogin.body.data.user.id],
        );
        const credentials = { account: 'stage-admin', password };
        const wrong = { ...credentials, password: 'wrong' };
        for (let i = 0; i < 3; i++) {
          assert.equal((await post('auth/password', wrong)).body.code, 'INVALID_CREDENTIALS');
        }
        const limited = await post('auth/password', credentials);
        assert.equal(limited.res.status, 429);
        assert.equal(limited.body.code, 'RATE_LIMIT');
        assert.match(limited.body.message, /秒后重试/);
        await new Promise((resolve) => setTimeout(resolve, 2100));
        const logged = await post('auth/password', credentials);
        assert.ok(logged.body.ok, logged.body.code);
        assert.equal(logged.body.data.access_token, undefined);
        const cookies = logged.res.headers.getSetCookie();
        assert.ok(
          cookies.length &&
            cookies.every(
              (s) => /HttpOnly/i.test(s) && /Secure/i.test(s) && /SameSite=Strict/i.test(s),
            ),
        );
        const cookie = cookies.map((s) => s.split(';')[0]).join('; ');
        const buyerLogin = await login(buyer);
        assert.equal(buyerLogin.body.ok, true, buyerLogin.body.code);
        const bearer = { authorization: 'Bearer ' + buyerLogin.body.data.access_token };
        const buyerPrincipal = await fetch(base + '/api/auth/me', { headers: bearer });
        assert.equal(buyerPrincipal.status, 200, JSON.stringify(await buyerPrincipal.json()));
        const image = Uint8Array.of(0xff, 0xd8, 0xff, 1);
        const uploadFile = async (
          body = image,
          key = randomUUID(),
          mime = 'image/jpeg',
          auth = bearer,
          name = '产品 + 报价.正面.JPEG',
        ) => {
          const res = await fetch(base + '/api/attachments', {
            method: 'POST',
            headers: {
              origin,
              ...(name ? { 'x-file-name': encodeURIComponent(name) } : {}),
              'content-type': mime,
              'x-idempotency-key': key,
              ...auth,
            },
            body,
          });
          return { res, body: await res.json() };
        };
        const uploadKey = randomUUID();
        completeFault = 'once';
        const upload = await uploadFile(image, uploadKey);
        assert.ok(upload.body.ok, upload.body.code);
        const fileId = upload.body.data.object_key;
        assert.match(fileId, /^cloud:\/\/fixtures\/material\//);
        assert.ok(files.has(fileId));
        const download = await fetch(
          base + '/api/attachments/download?key=' + encodeURIComponent(fileId),
          { headers: bearer },
        );
        assert.equal(download.status, 200);
        assert.equal(
          decodeURIComponent(download.headers.get('content-disposition')!),
          "attachment; filename*=UTF-8''产品 + 报价.正面.JPEG",
        );
        assert.equal(download.headers.get('content-type'), 'image/jpeg');
        assert.equal(
          (await fetch(base + '/api/attachments/download?key=' + encodeURIComponent(fileId)))
            .status,
          401,
        );
        assert.equal((await uploadFile(image, uploadKey)).body.data.object_key, fileId);
        assert.equal(uploads, 1);
        assert.equal(
          (await uploadFile(Uint8Array.of(0xff, 0xd8, 0xff, 2), uploadKey)).res.status,
          409,
        );
        assert.equal((await uploadFile(Uint8Array.of(1, 2, 3), uploadKey)).res.status, 400);
        assert.equal((await uploadFile(image, randomUUID(), 'text/plain')).res.status, 400);
        assert.equal(
          (await uploadFile(image, randomUUID(), 'image/jpeg', { authorization: '' })).res.status,
          401,
        );

        const lostKey = randomUUID();
        completeFault = 'unknown';
        assert.equal((await uploadFile(image, lostKey)).res.status, 503);
        assert.equal(removals, 0);
        completeFault = undefined;
        const recovered = await uploadFile(image, lostKey);
        assert.ok(files.has(recovered.body.data.object_key));
        assert.equal(uploads, 2);

        const failedKey = randomUUID();
        completeFault = 'rejected';
        assert.equal((await uploadFile(image, failedKey)).res.status, 400);
        assert.equal(removals, 1);
        completeFault = undefined;
        assert.ok((await uploadFile(image, failedKey)).body.ok);

        const competingKey = randomUUID();
        const beforeCompeting = uploads;
        const competing = await Promise.all([
          uploadFile(image, competingKey),
          uploadFile(image, competingKey),
        ]);
        assert.ok(competing.some((attempt) => attempt.body.ok));
        const winningFile = competing.find((attempt) => attempt.body.ok)!.body.data.object_key;
        assert.equal((await uploadFile(image, competingKey)).body.data.object_key, winningFile);
        assert.equal(uploads, beforeCompeting + 1);

        const limit = 10 * 1024 * 1024;
        const allowed = new Uint8Array(limit);
        allowed.set(image);
        assert.ok((await uploadFile(allowed)).body.ok);
        assert.equal((await uploadFile(new Uint8Array(limit + 1))).res.status, 413);
        for (const [name, expected] of [
          ['报价 (含税) 100%.PDF', '报价 (含税) 100%.PDF'],
          ['', '附件.pdf'],
          ['不匹配.exe', '附件.pdf'],
        ]) {
          const uploaded = await uploadFile(
            new TextEncoder().encode('%PDF-1.4'),
            randomUUID(),
            'application/pdf',
            bearer,
            name,
          );
          assert.ok(uploaded.body.ok, uploaded.body.code);
          const result = await fetch(
            base +
              '/api/attachments/download?key=' +
              encodeURIComponent(uploaded.body.data.object_key),
            { headers: bearer },
          );
          assert.equal(result.status, 200);
          assert.equal(
            decodeURIComponent(result.headers.get('content-disposition')!),
            "attachment; filename*=UTF-8''" + expected,
          );
        }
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
            material: {
              quantity: 2,
              notes: '500 ml',
              productImages: [upload.body.data.object_key],
            },
          },
          { ...bearer, 'x-idempotency-key': randomUUID() },
        );
        assert.ok(sample.body.ok, sample.body.code);
        const sampleId = sample.body.data.id;
        const initialQr = sample.body.data.qrCode;
        assert.match(initialQr, /^SENCHE:SQ1:[a-f0-9]{32}$/);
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
        assert.equal((await detail()).status, 'N2_WAREHOUSE_IN');
        assert.equal((await detail()).inventoryStatus, 'not_stocked');
        assert.equal((await detail()).reconciliation, undefined);
        assert.equal((await detail()).shelfId, null);
        assert.equal((await detail()).verified, false);
        const inspection = await post(
          'inbound/inspect',
          {
            receiptBatchId: receipt.body.data.id,
            version: receipt.body.data.version,
            outcome: 'passed',
          },
          { cookie, 'x-idempotency-key': randomUUID() },
        );
        assert.ok(inspection.body.ok, inspection.body.code);
        const confirm = {
          receiptBatchId: receipt.body.data.id,
          version: inspection.body.data.version,
          shelfId: 'http-shelf',
        };
        const confirmHeaders = { cookie, 'x-idempotency-key': randomUUID() };
        const confirmed = await post('inbound/confirm', confirm, confirmHeaders);
        assert.ok(confirmed.body.ok, confirmed.body.code);
        assert.deepEqual(
          (await post('inbound/confirm', confirm, confirmHeaders)).body,
          confirmed.body,
        );
        assert.equal((await detail()).status, 'N3_SAMPLE_AUDIT');
        assert.equal((await detail()).inventoryStatus, 'stored');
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
        assert.equal(sealed.qrCode, initialQr);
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
        assert.equal(sealed.selectionStage, 'N3_SAMPLE_AUDIT');
        const resolution = (await scanned.json()).data;
        assert.equal(resolution.available, false);
        assert.equal(resolution.sample, undefined);
        const audited = await fetch(
          base + '/api/audit?action=samples.update&objectId=' + sampleId,
          {
            headers: { cookie },
          },
        );
        assert.equal(audited.status, 200);
        const auditRows = (await audited.json()).data.rows;
        assert.deepEqual(auditRows[0].detail.fields, ['status', 'tags', 'verified']);
        const currentUser = await pool.query(
          "SELECT version FROM senche.sys_user WHERE id='buyer-user'",
        );
        const revoke = await post(
          'rbac/users/buyer-user/unbind-wechat',
          { version: currentUser.rows[0].version },
          { cookie, 'x-idempotency-key': randomUUID() },
        );
        assert.equal(revoke.body.ok, true, revoke.body.code);
        const denied = await fetch(base + '/api/auth/me', { headers: bearer });
        assert.equal(denied.status, 401);
        assert.equal((await denied.json()).code, 'SESSION_REVOKED');
      } finally {
        console.error('stage-one app close start', gateway);
        await app.close();
        console.error('stage-one app close end', gateway);
        globalThis.fetch = http;
        delete process.env.CLOUDBASE_ENV_ID;
        delete process.env.CLOUDBASE_API_KEY;
      }
    },
  );
