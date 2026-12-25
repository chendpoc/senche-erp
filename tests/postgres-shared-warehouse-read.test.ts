import { productionTarget } from '../packages/constants/src/target.ts';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { sharedWebSnapshot } from '../packages/database/src/shared-web-snapshot.ts';
import { sharedWarehouseRead, supportsSharedRead } from '../packages/database/src/shared-warehouse-read.ts';
import { testWorkspaceId as workspace } from '../scripts/fixtures/workspace.ts';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { createGateway, provisionGatewayAdmin } from '../packages/database/src/gateway.ts';
import { handleBusinessRequest } from '../packages/database/src/bff.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { sharedMigration } from './helpers/shared-migration.ts';
import { inviteNativeUser } from './helpers/native-fixture.ts';
import { nativeIdentityDigest } from '../packages/database/src/native-auth.ts';

const require = createRequire(import.meta.url);
const { createHandler, APP_ID, WORKSPACE_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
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
      for (const role of ['anon','authenticated','service_role'])
        if (!(await pool.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount)
          await pool.query('CREATE ROLE '+role);
      for (const file of ['102_mp_warehouse_read.sql','103_web_session.sql','106_web_snapshot.sql','108_mp_preflight.sql','109_web_ready.sql'])
        await pool.query(await sharedMigration(file));
      const readiness = () => transaction(pool, async tx => {
        await tx.query('SET LOCAL ROLE service_role');
        return (await tx.query('SELECT public.senche_web_ready_v1() AS result')).rows[0].result.ready;
      });
      assert.equal(await readiness(), false, 'business readiness requires the allowlist RPC');
      await pool.query(await sharedMigration('104_web_allowlist.sql'));
      assert.equal(await readiness(), false, 'business readiness requires the identity bridge');
      for (const file of ['101_mp_auth_rpc.sql','110_mp_bridge.sql'])
        await pool.query(await sharedMigration(file));
      await pool.query(await readFile(new URL('../packages/database/src/sql/029_session_policy.sql', import.meta.url), 'utf8'));
      await pool.query(await sharedMigration('115_workspace_authority.sql'));
      await pool.query(await sharedMigration('116_native_invitations.sql'));
      assert.equal(await readiness(), true);
      const gateway = createGateway(pool, workspace);
      const secret = 'bff-test-secret'.repeat(4);
      const admin = 'trusted-wx-fixture-admin',
        buyer = 'trusted-wx-fixture-buyer';
      const adminPhone = phoneNumberFields('13800000001', secret);
      await provisionGatewayAdmin(
        pool,
        { identityDigest: hash('unused-bootstrap-openid'), phoneHmac: adminPhone.phoneHmac, maskedPhone: adminPhone.phoneMasked },
        workspace,
      );
      const a = await inviteNativeUser(pool, {
        id: 'native-admin', name: '原生管理员', openId: admin, appId: APP_ID, workspace,
        roleIds: ['super_admin'],
      });
      const b = await inviteNativeUser(pool, {
        id: 'native-buyer', name: '原生买手', openId: buyer, appId: APP_ID, workspace,
        roleIds: ['internal_buyer'],
      });
      await transaction(pool, (tx) => tx.query(
        "INSERT INTO sys_role_menu (id,role_id,menu_id) VALUES ('buyer:export','internal_buyer','sample:export:xlsx') ON CONFLICT DO NOTHING",
      ));
      const handler = createHandler({
        env: { SENCHE_WAREHOUSE_SIGNING_KEY: secret },
        read: gateway.readWarehouse,
        commit: gateway.commitWarehouse,
        warehousePayloadLimit: Infinity,
      });
      const call = async (openId: string, action: string, args: unknown[] = []) =>
        handleBusinessRequest(
          gateway,
          { action, args },
          { client: 'miniprogram', appId: APP_ID, workspace, openId },
          () => handler({ action, args }, { APPID: APP_ID, OPENID: openId, ENV: 'fixture' }),
        );
      const unauthed = await call('unbound-openid-fixture', 'getSnapshot');
      assert.equal(unauthed.status, 401);
      const uid = b.user.id;
      const credentialMix = await handleBusinessRequest(
        gateway,
        { action: 'getSnapshot', args: [] },
        { client: 'miniprogram', appId: 'wx000000000000000000', workspace, openId: admin },
        () => { throw new Error('must not render'); },
      );
      assert.equal(credentialMix.status, 401);
      await gateway.run(async () => {
        const doc = (await gateway.readWarehouse())!;
        const data = JSON.parse(doc.payload);
        data.state.users.find((u: {id:string}) => u.id === 'system-bootstrap').sensitiveView = true;
        data.state.types = [{ id: 'type-a', code: 'T1', name: '款', nextUnit: 0, visibility: 'public' }];
        data.state.parcels = [{ id: 'parcel-a', carrier: '测试', trackingNo: 'T1' }];
        data.state.samples = [
          [uid, 'own'],
          [a.user.id, 'other'],
        ].map(([owner, id]) => ({
          id,
          name: id,
          code: id,
          images: [],
          quantity: 1,
          settled: false,
          supplier: '工厂', contact:'protected-contact', cost:398,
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
        assert.ok(String(url).endsWith('/rpc/senche_native_read_v1'));
        const { workspace, app_id, identity_hash, sample_id_filter, request_id, scope_permission } = JSON.parse(String(options?.body));
        try {
          const result = await pool.query('SELECT public.senche_native_read_v1($1,$2,$3,$4,$5,$6) AS doc', [
            workspace, app_id, identity_hash, sample_id_filter, request_id, scope_permission,
          ]);
          return Response.json(result.rows[0].doc);
        } catch (err) {
          const e = err as { code: string; message: string };
          if (e.code !== 'P0001') throw err;
          return Response.json({ code: 'DATABASE_' + e.code, message: e.message }, { status: 400 });
        }
      };
      const preflight = (action: string, args: unknown[], openId = buyer) =>
        sharedWarehouseRead({ action, args }, { client: 'miniprogram', appId: APP_ID, openId }, workspace,
          'service-key', doc => handler({action, args}, {OPENID:openId,APPID:APP_ID,ENV:'fixture'}, undefined, doc), bridge);
      const requestId = 'request-fixture-original';
      const scope = { id: WORKSPACE_ID, memberId: uid, accountId: nativeIdentityDigest(APP_ID, buyer) };
      const readResult = () => preflight('getCreateRequestResult', [requestId, scope]);
      const receipt = async (userId: string, body: unknown) => {
        await pool.query(`INSERT INTO senche.gateway_warehouse_fragment(path,entry,body) VALUES ('["root","createRequests"]',$1,$2)
          ON CONFLICT(path,entry) DO UPDATE SET body=excluded.body`, ['/'+userId+':'+requestId,JSON.stringify(body)]);
      };
      await receipt(a.user.id, {status:'rejectedFinal',reason:'closedBeforeCommit'});
      const pending = await readResult();
      assert.ok(pending.ok, JSON.stringify(pending));
      assert.equal(pending.data.status,'pending');
      const reviewed = await preflight('reviewCreate', [{ name:'测试杯', category:['家居生活','杯壶器皿'], spec:'350 mL',
        quantity:2,supplier:'厂家',carrier:'顺丰速运',trackingNo:'CDPF11-TEST',images:[] },requestId,{intent:'createNew',scope}]);
      assert.ok(reviewed.ok, JSON.stringify(reviewed));
      assert.equal(reviewed.data.status,'pending');
      await receipt(uid, { id:'other', digest:'a'.repeat(64) });
      const hidden = await readResult();
      assert.equal(hidden.data.status,'committed');
      assert.equal(hidden.data.canOpen,false);
      await receipt(uid, null);
      assert.equal((await readResult()).data.reason,'unverifiable');
      const wrongIdentity = await sharedWarehouseRead(
        { action: 'getCreateRequestResult', args: [requestId, scope] },
        { client: 'miniprogram', appId: 'wx000000000000000000', openId: buyer },
        workspace, 'service-key', () => { throw new Error('must not render'); }, bridge,
      );
      assert.equal(wrongIdentity.code,'INVITE_REQUIRED');
      const wrongScope = await preflight('getCreateRequestResult',[requestId,{...scope,memberId:'other'}]);
      assert.equal(wrongScope.code,'SCOPE');
      const webCode = await call(admin, 'issueWebLogin');
      assert.equal(webCode.ok, true);
      const webCall = (accessToken: string, action: string, args: unknown[] = []) =>
        handleBusinessRequest(gateway, {action,args}, {client:'web', accessToken},
          () => createHandler({read:gateway.readWarehouse,commit:gateway.commitWarehouse,
            env:{SENCHE_ADMIN_URL:productionTarget.adminUrl}})({action,args},{APPID:APP_ID,ENV:'fixture'},{credential:accessToken}));
      const login = await webCall(webCode.data.token,'webLogin');
      assert.equal(login.ok,true,JSON.stringify(login));
      const webToken = login.data.access_token;
      const webRead = (credential: string, scope = workspace) => sharedWebSnapshot([],
        {client:'web',accessToken:credential},scope,'service-key',async (url,init) => {
          assert.ok(String(url).endsWith('/rpc/senche_web_snapshot_v1'));
          const p = JSON.parse(String(init?.body));
          try {
            const result = await pool.query('SELECT public.senche_web_snapshot_v1($1,$2) AS doc',[p.workspace,p.access_hash]);
            return Response.json(result.rows[0].doc);
          } catch (error) {
            const e = error as {code: string; message: string};
            return Response.json({code:e.code,message:e.message},{status:400});
          }
        });
      assert.equal((await webRead('0'.repeat(64))).code,'UNAUTHORIZED');
      assert.equal((await webRead(webToken,'other')).code,'TARGET');
      for (const managed of [false, true]) {
        if (managed)
          await pool.query(`INSERT INTO senche.wf_instance(id,sample_id,definition_version_id,status,state,configured_flow,current_node_key)
        VALUES ('i','own','standard-sample-v1/1','active','{"activeNodes":["N2_WAREHOUSE_IN"],"completedNodes":["N1_SUBMIT"]}',true,'N2_WAREHOUSE_IN')`);
        const actualWeb = await webRead(webToken);
        const directWeb = await webCall(webToken,'getSnapshot');
        assert.equal(actualWeb.ok, true, JSON.stringify(actualWeb));
        assert.equal(directWeb.ok, true, JSON.stringify(directWeb));
        for (const key of ['user','users','samples','types','shelves','categoryNodes','tasks','logs','permissions'])
          assert.deepEqual(actualWeb.data[key], directWeb.data[key], 'web '+key);
        for (const identity of [buyer, admin]) {
          for (const [action, args] of [
            ['getSnapshot', [{ thumbnails: true }]],
            ['getSample', ['own', { view: 'detailPage' }]],
            ['getSample', ['other']],
          ] as const) {
            const command = { action, args: [...args] };
            const expected = await call(identity, action, [...args]);
            const actual = await sharedWarehouseRead(
              command,
              { client: 'miniprogram', appId: APP_ID, openId: identity },
              workspace,
              'service-key',
              (doc) => handler(command, { OPENID: identity, APPID: APP_ID, ENV: 'fixture' }, undefined, doc),
              bridge,
            );
            assert.deepEqual(actual, expected, identity + ' ' + action + ' ' + JSON.stringify(args));
          }
        }
      }
      await pool.query("UPDATE senche.wf_instance SET current_node_key='N6B_PRICING_BOM' WHERE id='i'");
      const blindWeb = await webRead(webToken);
      assert.equal(blindWeb.ok,true,JSON.stringify(blindWeb));
      const blind = blindWeb.data.samples.find((row:{id:string})=>row.id==='own');
      for (const key of ['ownerId','ownerName','submitterId','buyer_phone'])
        assert.equal(blind[key],undefined,'hidden buyer field '+key);
      assert.ok(blindWeb.data.users.every((u:{id:string})=>u.id===a.user.id));
      await pool.query("UPDATE senche.sys_role SET data_scope='SELF' WHERE id='super_admin'");
      const scoped = await webRead(webToken);
      assert.equal(scoped.ok,true);
      assert.deepEqual(scoped.data.samples.map((s:{id:string})=>s.id),['other']);
      // Reassign the former administrator to a custom warehouse-wide reader.
      // The web-session admission grant also permits opening the administration page.
      // Native snapshot reads require only the list grant.
      await pool.query("INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('list_only','只读','ALL')");
      await pool.query("INSERT INTO senche.sys_role_menu(id,role_id,menu_id) VALUES ('lo:list','list_only','sample:list:view'), ('lo:web','list_only','mp:allowlist:manage')");
      await pool.query("UPDATE senche.sys_user_role SET role_id='list_only' WHERE user_id=$1 AND role_id='super_admin'", [a.user.id]);
      await pool.query("UPDATE senche.wf_instance SET deleted_at=now() WHERE id='i'");
      const cmd = {action:'getSnapshot',args:[]};
      const customMobile = await sharedWarehouseRead(cmd,{client:'miniprogram',appId:APP_ID,openId:admin},
        workspace,'service-key',doc=>handler(cmd,{OPENID:admin,APPID:APP_ID,ENV:'fixture'},undefined,doc),bridge);
      const noCreate = await preflight('getCreateRequestResult',[requestId,scope],admin);
      assert.equal(noCreate.code,'FORBIDDEN');
      for (const reply of [await webRead(webToken),customMobile]) {
        assert.ok(reply.ok, JSON.stringify(reply));
        assert.deepEqual(reply.data.samples.map((r:{id:string})=>r.id).sort(),['other','own']);
        assert.equal(reply.data.user.role,'buyer');
        assert.deepEqual(reply.data.users.map((u:{id:string})=>u.id),[a.user.id]);
        const foreign = reply.data.samples.find((r:{id:string})=>r.id==='own');
        assert.equal(foreign.trackingNo,undefined);
        assert.ok(reply.data.samples.every((r:{canEdit:boolean})=>!r.canEdit));
        assert.equal(reply.data.sensitivePolicy,undefined);
        assert.ok(!JSON.stringify(reply.data).includes('protected-contact'));
        assert.ok(reply.data.samples.every((r:{cost?:number})=>r.cost === undefined));
      }
      await pool.query("INSERT INTO senche.sys_role(id,name,data_scope) VALUES ('self_create','个人建档','SELF')");
      await pool.query("INSERT INTO senche.sys_role_menu(id,role_id,menu_id) VALUES ('self:create','self_create','sample:record:create')");
      await pool.query("INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('admin:self:create',$1,'self_create')", [a.user.id]);
      for (const hasList of [true, false]) {
        if (!hasList) await pool.query("UPDATE senche.sys_role_menu SET deleted_at=now() WHERE id='lo:list'");
        const projection = (await pool.query('SELECT public.senche_native_read_v1($1,$2,$3,$4,$5,$6) AS snapshot',
          [workspace,APP_ID,nativeIdentityDigest(APP_ID,admin),null,requestId,'sample:record:create'])).rows[0].snapshot;
        assert.equal(projection.bounded,true);
        assert.deepEqual(projection.core.biz_sample.map((sample:{id:string})=>sample.id),['other']);
        assert.deepEqual(Object.keys(projection.requestReceipts),[a.user.id+':'+requestId]);
      }
      await pool.query("UPDATE senche.sys_user_access_token SET revoked_at=now() WHERE token_digest=$1",[hash(webToken)]);
      assert.equal((await webRead(webToken)).code,'UNAUTHORIZED');
      await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id='native-buyer'");
      const revoked = await sharedWarehouseRead(
        { action: 'getSnapshot' },
        { client: 'miniprogram', appId: APP_ID, openId: buyer },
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

test('shared reads preflight new sheets only and never handle native photos', () => {
  const env = 'combined-pony-d8g6eu28363d20b29';
  assert.equal(supportsSharedRead(env, 'uploadImage', []), true);
  for (const action of ['reserveSamplePhoto', 'finalizeSamplePhoto']) {
    for (const id of ['', 'sample-existing'])
      assert.equal(supportsSharedRead(env, action, ['request', id]), false);
  }
  assert.equal(supportsSharedRead(env, 'uploadSampleSheet', []), false);
  assert.equal(supportsSharedRead(env, 'uploadSampleSheet', [null, null, null, 'sample-existing']), false);
  assert.equal(supportsSharedRead(env, 'uploadSampleSheet', [null, null, null, '']), true);
});
