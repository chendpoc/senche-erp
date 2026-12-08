import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { sharedWarehouseRead } from '../cloudfunctions/sencheWarehouse/postgres/shared-warehouse-read.mts';
import { approvedDemoWorkspaceId as workspace } from '../cloudfunctions/sencheWarehouse/postgres/rbac-access.mts';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { createGateway, provisionGatewayAdmin } from '../cloudfunctions/sencheWarehouse/postgres/gateway.mts';
import { handleBusinessRequest } from '../cloudfunctions/sencheWarehouse/postgres/bff.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';

const require = createRequire(import.meta.url);
const { createHandler, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { phoneNumberFields } = require('../cloudfunctions/sencheWarehouse/membership.js');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
test(
  'shared gateway gives the same authorized home and detail views as the native PostgreSQL BFF',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const db = 'senche_bff_' + randomBytes(8).toString('hex');
    const control = createPool({ DATABASE_URL: url.href });
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      await pool.query(
        await readFile(
          new URL(
            '../cloudfunctions/sencheWarehouse/postgres/shared-sql/102_mp_warehouse_read.sql',
            import.meta.url,
          ),
          'utf8',
        ),
      );
      const gateway = createGateway(pool, workspace);
      const secret = 'bff-test-secret'.repeat(4);
      const admin = 'trusted-wx-fixture-admin',
        buyer = 'trusted-wx-fixture-buyer';
      const adminPhone = phoneNumberFields('13800000001', secret);
      const buyerPhone = phoneNumberFields('13800000002', secret);
      await provisionGatewayAdmin(
        pool,
        { identityDigest: hash(admin), phoneHmac: adminPhone.phoneHmac, maskedPhone: adminPhone.phoneMasked },
        workspace,
      );
      await transaction(pool, async (tx) => {
        await tx.query(
          "INSERT INTO sys_mp_allowlist (id,phone_hmac,phone_masked,dept_id,preset_name) VALUES ('buyer',$1,$2,'root','买手')",
          [buyerPhone.phoneHmac, buyerPhone.phoneMasked],
        );
        await tx.query(
          "INSERT INTO sys_mp_allowlist_role (id,allowlist_id,role_id) VALUES ('buyer:role','buyer','internal_buyer')",
        );
        await tx.query(
          "INSERT INTO sys_role_menu (id,role_id,menu_id) VALUES ('buyer:export','internal_buyer','sample:export:xlsx') ON CONFLICT DO NOTHING",
        );
      });
      const handler = createHandler({
        read: gateway.readWarehouse,
        commit: gateway.commitWarehouse,
        warehousePayloadLimit: Infinity,
      });
      const call = async (openId: string, token: string, action: string, args: unknown[] = []) =>
        handleBusinessRequest(
          gateway,
          { action, args },
          {
            client: 'miniprogram',
            openId,
            accessToken: token,
            phoneSecret: secret,
            getPhoneNumber: async () => ({
              countryCode: '86',
              purePhoneNumber: openId === admin ? '13800000001' : '13800000002',
            }),
          },
          () => handler({ action, args }, { APPID: APP_ID, OPENID: openId, ENV: 'fixture' }),
        );
      const unauthed = await call(buyer, '', 'getSnapshot');
      assert.equal(unauthed.status, 401);
      const a = await call(admin, '', 'auth.mpBindPhone', [{ code: 'admin-code' }]);
      const b = await call(buyer, '', 'auth.mpBindPhone', [{ code: 'buyer-code' }]);
      assert.equal(a.ok, true, JSON.stringify(a));
      assert.equal(b.ok, true, JSON.stringify(b));
      const token = b.data.access_token,
        uid = b.data.user.id;
      const credentialMix = await call(admin, token, 'getSnapshot');
      assert.equal(credentialMix.status, 401);
      await gateway.run(async () => {
        const doc = (await gateway.readWarehouse())!;
        const data = JSON.parse(doc.payload);
        data.state.types = [{ id: 'type-a', code: 'T1', name: '款', nextUnit: 0, visibility: 'public' }];
        data.state.parcels = [{ id: 'parcel-a', carrier: '测试', trackingNo: 'T1' }];
        data.state.samples = [
          [uid, 'own'],
          ['system-bootstrap', 'other'],
        ].map(([owner, id]) => ({
          id,
          name: id,
          code: id,
          images: [],
          quantity: 1,
          settled: false,
          supplier: '工厂',
          typeId: 'type-a',
          ownerId: owner,
          submitterId: owner,
          status: 'pending',
          category: ['家居生活', '杯壶器皿'],
          categoryId: 'initial-category-0-0',
          parcelId: 'parcel-a',
          carrier: '测试',
          trackingNo: 'T1',
        }));
        assert.equal(await gateway.commitWarehouse(doc.revision, JSON.stringify(data)), true);
      });

      const bridge: typeof fetch = async (url, options) => {
        assert.ok(String(url).endsWith('/rpc/senche_mp_read_v1'));
        const { workspace, identity_hash, access_hash, sample_id_filter } = JSON.parse(String(options?.body));
        try {
          const result = await pool.query('SELECT public.senche_mp_read_v1($1,$2,$3,$4) AS doc', [
            workspace,
            identity_hash,
            access_hash,
            sample_id_filter,
          ]);
          return Response.json(result.rows[0].doc);
        } catch (err) {
          const e = err as { code: string; message: string };
          if (e.code !== 'P0001') throw err;
          return Response.json({ code: 'DATABASE_' + e.code, message: e.message }, { status: 400 });
        }
      };
      for (const managed of [false, true]) {
        if (managed)
          await pool.query(`INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        VALUES ('i','own','standard-sample-v1/1','active','{"activeNodes":["N2_WAREHOUSE_IN"],"completedNodes":["N1_SUBMIT"]}',true,'N2_WAREHOUSE_IN')`);
        for (const identity of [buyer, admin]) {
          const credential = identity === buyer ? token : a.data.access_token;
          for (const [action, args] of [
            ['getSnapshot', [{ thumbnails: true }]],
            ['getSample', ['own', { view: 'detailPage' }]],
            ['getSample', ['other']],
          ] as const) {
            const command = { action, args: [...args] };
            const expected = await call(identity, credential, action, [...args]);
            const actual = await sharedWarehouseRead(
              command,
              { client: 'miniprogram', openId: identity, accessToken: credential },
              workspace,
              'service-key',
              (doc) => handler(command, { OPENID: identity, APPID: APP_ID, ENV: 'fixture' }, undefined, doc),
              bridge,
            );
            assert.deepEqual(actual, expected, identity + ' ' + action + ' ' + JSON.stringify(args));
          }
        }
      }
      await pool.query("UPDATE senche.sys_mp_allowlist SET active=false WHERE id='buyer'");
      const revoked = await sharedWarehouseRead(
        { action: 'getSnapshot' },
        { client: 'miniprogram', openId: buyer, accessToken: token },
        workspace,
        'service-key',
        () => {
          throw new Error('must not render');
        },
        bridge,
      );
      assert.equal(revoked.code, 'ACCOUNT_DISABLED');
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  },
);
