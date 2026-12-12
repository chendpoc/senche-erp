import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.ts';
import { createGateway, provisionGatewayAdmin } from '../cloudfunctions/sencheWarehouse/postgres/gateway.ts';
import { handleBusinessRequest } from '../cloudfunctions/sencheWarehouse/postgres/bff.ts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.ts';

const require = createRequire(import.meta.url);
const { createHandler, WORKSPACE_ID, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { phoneNumberFields } = require('../cloudfunctions/sencheWarehouse/membership.js');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
test(
  'deployed BFF enforces credentials, action permissions and SELF before detail, edit and export',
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
      const gateway = createGateway(pool, WORKSPACE_ID);
      const secret = 'bff-test-secret'.repeat(4);
      const admin = 'trusted-wx-fixture-admin',
        buyer = 'trusted-wx-fixture-buyer';
      const adminPhone = phoneNumberFields('13800000001', secret);
      const buyerPhone = phoneNumberFields('13800000002', secret);
      await provisionGatewayAdmin(
        pool,
        { identityDigest: hash(admin), phoneHmac: adminPhone.phoneHmac, maskedPhone: adminPhone.phoneMasked },
        WORKSPACE_ID,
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
        exportService: {
          run: async ({ snapshot }: { snapshot: { samples: { id: string }[] } }) => ({
            ids: snapshot.samples.map((s) => s.id),
          }),
        },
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
      const { adminHttp, adminUrl } = require('../cloudfunctions/sencheWarehouse/admin/http.ts');
      const unauthed = await call(buyer, '', 'getSnapshot');
      assert.equal(unauthed.status, 401);
      const a = await call(admin, '', 'auth.mpBindPhone', [{ code: 'admin-code' }]);
      const b = await call(buyer, '', 'auth.mpBindPhone', [{ code: 'buyer-code' }]);
      assert.equal(a.ok, true, JSON.stringify(a));
      assert.equal(b.ok, true, JSON.stringify(b));
      const token = b.data.access_token,
        uid = b.data.user.id;
      const adminToken = a.data.access_token;
      const stageList = await call(admin, adminToken, 'samples.list', [{ pageSize: 200 }]);
      assert.equal(stageList.ok, true, JSON.stringify(stageList));
      const category = { name: '云函数桥接品类' };
      const created = await call(admin, adminToken, 'master.categories.create', [category, 'bridge-category-1']);
      assert.equal(created.ok, true, JSON.stringify(created));
      const categoryReplay = await call(admin, adminToken, 'master.categories.create', [category, 'bridge-category-1']);
      assert.deepEqual(categoryReplay, created);
      const categoryConflict = await call(admin, adminToken, 'master.categories.create', [{ name: '另一品类' }, 'bridge-category-1']);
      assert.equal(categoryConflict.status, 409);
      const users = await call(admin, adminToken, 'rbac.users.list', [{ pageSize: 200 }]);
      assert.equal(users.status, 403);
      await transaction(pool, tx => tx.query("UPDATE sys_menu SET client_scope='both' WHERE id='sys:user:manage'"));
      const miniUsers = await call(admin, adminToken, 'rbac.users.list', [{ pageSize: 200 }]);
      assert.equal(miniUsers.ok, true, JSON.stringify(miniUsers));
      const userInput = { name: '桥接买手', dept_id: 'root', status: 'active', role_ids: ['external_buyer'] };
      const userCreated = await call(admin, adminToken, 'rbac.users.create', [userInput, 'bridge-user-1']);
      assert.equal(userCreated.ok, true, JSON.stringify(userCreated));
      const userReplay = await call(admin, adminToken, 'rbac.users.create', [userInput, 'bridge-user-1']);
      assert.deepEqual(userReplay, userCreated);
      assert.equal((await call(buyer, token, 'rbac.users.list', [{ pageSize: 200 }])).status, 403);
      assert.equal((await call(buyer, token, 'samples.list', [])).status, 400);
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
      const list = await call(buyer, token, 'getSnapshot');
      assert.equal(list.ok, true, JSON.stringify(list));
      assert.deepEqual(
        list.data.samples.map((s: { id: string }) => s.id),
        ['own'],
      );
      assert.ok(list.data.permissions.includes('sample:list:view'));
      await transaction(pool, tx => tx.query(
        "UPDATE sys_user SET service_fields=jsonb_set(coalesce(service_fields,'{}'::jsonb),'{attributes}',coalesce(service_fields->'attributes','{}'::jsonb)||jsonb_build_object('sampleExport',true)) WHERE id=$1", [uid]));
      for (const [name, args] of [
        ['getSample', ['other']],
        ['saveSample', [{ name: 'x' }, 'other']],
        ['previewSampleExport', [{ scope: 'single', sampleId: 'other' }]],
        ['maintainShelf', [{}]],
      ] as [string, unknown[]][]) {
        const reply = await call(buyer, token, name, args);
        assert.equal(reply.status, 403, JSON.stringify(reply));
      }
      const edit = await call(buyer, token, 'saveSample', [{ name: 'changed' }, 'own']);
      assert.equal(edit.ok, true, JSON.stringify(edit));
      const exp = await call(buyer, token, 'previewSampleExport', [{ scope: 'all' }]);
      assert.deepEqual(exp.data.ids, ['own']);
      await transaction(pool, tx => tx.query(
        "INSERT INTO sys_user_role(id,user_id,role_id) VALUES('list-add-on',$1,'warehouse_sample_reader')",[uid]));
      const wider = await call(buyer,token,'getSnapshot');
      assert.ok(wider.ok, JSON.stringify(wider));
      assert.deepEqual(wider.data.samples.map((s:{id:string})=>s.id).sort(), ['other','own']);
      const foreign = wider.data.samples.find((s:{id:string})=>s.id==='other');
      assert.equal(foreign.canEdit,false);
      assert.equal(foreign.trackingNo,undefined);
      assert.equal((await call(buyer, token, 'getSample', ['other'])).ok,true);
      assert.equal((await call(buyer, token, 'saveSample', [{ name: 'forbidden' }, 'other'])).status,403);
      assert.equal((await call(buyer, token, 'previewSampleExport', [{scope:'single', sampleId:'other'}])).status,403);
      const ownExport = await call(buyer, token, 'previewSampleExport', [{scope:'all'}]);
      assert.deepEqual(ownExport.data.ids,['own']);
      await transaction(pool, tx => tx.query("DELETE FROM sys_user_role WHERE id='list-add-on'"));
      assert.equal((await call(buyer,token,'getSample',['other'])).status,403);
      const code = await call(buyer, token, 'issueWebLogin');
      assert.equal(code.ok, true, JSON.stringify(code));
      const httpHandler = createHandler({
        read: gateway.readWarehouse,
        commit: gateway.commitWarehouse,
        warehousePayloadLimit: Infinity,
        env: { SENCHE_ADMIN_URL: adminUrl },
      });
      const http = adminHttp(
        adminUrl,
        (
          cmd: { action: string; args: unknown[] },
          web: { credential: string; refreshCredential?: string; revision?: number },
        ) =>
          handleBusinessRequest(
            gateway,
            cmd,
            {
              client: 'web',
              accessToken: web.credential,
              refreshToken: web.refreshCredential,
              phoneSecret: secret,
            },
            () => httpHandler(cmd, { APPID: APP_ID, ENV: 'fixture' }, web),
          ),
        import.meta.dirname,
      );
      const post = (action: string, args: unknown[], cookie = '') =>
        http({
          httpMethod: 'POST',
          path: '/mini',
          headers: {
            origin: 'https://senche.space',
            'content-type': 'application/json',
            cookie,
          },
          body: JSON.stringify({ action, args }),
        });
      const login = await post('webLogin', [code.data.token]);
      assert.equal(login.statusCode, 200, login.body);
      const cookie = login.headers['Set-Cookie'].split(';')[0];
      const replay = await post('webLogin', [code.data.token]);
      assert.equal(replay.statusCode, 401);
      const webList = await post('getSnapshot', [], cookie);
      assert.equal(webList.statusCode, 200, webList.body);
      assert.deepEqual(
        JSON.parse(webList.body).data.samples.map((row: { id: string }) => row.id),
        ['own'],
      );
      assert.equal((await post('getSample', ['other'], cookie)).statusCode, 403);
      const out = await call(buyer, token, 'allowlist.revoke', [{ id: 'buyer', version: 1 }]);
      assert.equal(out.status, 403);
      const faked = await call(buyer, token, 'getSample', [
        'other',
        { role: 'super_admin', userId: 'system-bootstrap' },
      ]);
      assert.equal(faked.status, 403);
      await transaction(pool,async tx=>{
        await tx.query('UPDATE sys_user_role SET role_id=$1 WHERE user_id=$2 AND role_id=$3',['hr_reporting',uid,'internal_buyer']);
      });
      assert.equal((await post('getSnapshot',[],cookie)).statusCode,403);
      const hr = await post('auth.webProfile',[],cookie);
      assert.equal(hr.statusCode,200,hr.body);
      assert.deepEqual(JSON.parse(hr.body).data.permissions,['stats:hr:view']);
      assert.equal((await post('stats.hrMonthlyInbound',[{month:'2026-12'}],cookie)).statusCode,200);
      assert.equal((await post('getSample',['own'],cookie)).statusCode,403);
      await transaction(pool, (tx) =>
        tx.query("UPDATE sys_mp_allowlist SET active=false,version=version+1 WHERE id='buyer'"),
      );
      assert.equal((await call(buyer, token, 'getSnapshot')).status, 401);
      assert.equal((await post('getSnapshot', [], cookie)).statusCode, 401);
      assert.equal(
        (await call(buyer, '', 'auth.refresh', [{ refresh_token: b.data.refresh_token }])).status,
        401,
      );
    } finally {
      await pool.end();
      try {
        await control.query('DROP DATABASE ' + db);
      } finally {
        await control.end();
      }
    }
  },
);
