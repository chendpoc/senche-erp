import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../packages/database/src/database.ts';
import { createGateway, provisionGatewayAdmin } from '../packages/database/src/gateway.ts';
import { handleBusinessRequest } from '../packages/database/src/bff.ts';
import { migrate } from '../packages/database/src/migrate.ts';
import { inviteNativeUser } from './helpers/native-fixture.ts';
import { nativeIdentityDigest } from '../packages/database/src/native-auth.ts';

const require = createRequire(import.meta.url);
const { createHandler, WORKSPACE_ID, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
const { phoneNumberFields } = require('../cloudfunctions/sencheWarehouse/membership.js');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

// 与 tests/cloud-create-request.test.js 相同的建档字段：意图与原号在 args[2]/args[3]，不进业务字段
const fields = {
  name: '测试杯',
  category: ['家居生活', '杯壶器皿'],
  spec: '350 mL',
  supplier: '厂家',
  quantity: 2,
  carrier: '顺丰速运',
  trackingNo: 'PG-SHARED-TEST',
  images: [],
};

// 参考契约：直连 PG 的 BFF 链路下，同一操作人同一原号重复建档只回同一成功事实；
// 这是未来共享网关 SQL 实现要满足的契约刻画，不代表该 SQL 已存在。
test(
  'duplicate native create replays one receipt; disabling the account blocks the retry without a new write',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const db = 'senche_shared_create_' + randomBytes(8).toString('hex');
    const control = createPool({ DATABASE_URL: url.href });
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      const gateway = createGateway(pool, WORKSPACE_ID);
      const secret = 'shared-create-secret'.repeat(4);
      const admin = 'trusted-wx-shared-admin',
        buyer = 'trusted-wx-shared-buyer';
      const adminPhone = phoneNumberFields('13800000001', secret);
      await provisionGatewayAdmin(
        pool,
        { identityDigest: hash('unused-bootstrap-openid'), phoneHmac: adminPhone.phoneHmac, maskedPhone: adminPhone.phoneMasked },
        WORKSPACE_ID,
      );
      await inviteNativeUser(pool, {
        id: 'native-admin', name: '原生管理员', openId: admin, appId: APP_ID, workspace: WORKSPACE_ID,
        roleIds: ['super_admin'],
      });
      await inviteNativeUser(pool, {
        id: 'native-buyer', name: '原生买手', openId: buyer, appId: APP_ID, workspace: WORKSPACE_ID,
        roleIds: ['internal_buyer'],
      });
      const handler = createHandler({
        read: gateway.readWarehouse,
        commit: gateway.commitWarehouse,
        warehousePayloadLimit: Infinity,
        // 显式签名密钥：契约只关注建档回执，不依赖环境标识派生密钥
        env: { SENCHE_WAREHOUSE_SIGNING_KEY: 'shared-contract-key'.repeat(4) },
      });
      const call = async (openId: string, action: string, args: unknown[] = []) =>
        handleBusinessRequest(
          gateway,
          { action, args },
          { client: 'miniprogram', appId: APP_ID, workspace: WORKSPACE_ID, openId },
          () => handler({ action, args }, { APPID: APP_ID, OPENID: openId, ENV: 'fixture' }),
        );
      const home = await call(buyer, 'getSnapshot');
      assert.equal(home.ok, true, JSON.stringify(home));
      // 本轮范围从落库 payload 取成员映射：与客户端每次建档动作确认的范围一致
      // PG 的 revision 是每次读取生成的乐观锁令牌，不作为状态判据；逐字节比对已落库 payload
      const readDoc = () =>
        gateway.run(async () => {
          const doc = (await gateway.readWarehouse())!;
          return { raw: doc.payload, payload: JSON.parse(doc.payload) };
        });
      const seeded = await readDoc();
      const memberId = seeded.payload.members[nativeIdentityDigest(APP_ID, buyer)];
      assert.ok(memberId, 'buyer member mapping after bind');
      const scope = { id: WORKSPACE_ID, memberId, accountId: nativeIdentityDigest(APP_ID, buyer) };
      const request = 'create-shared-pg-000001';
      const intent = { intent: 'createNew', scope };
      const created = await call(buyer, 'saveSample', [fields, '', request, intent]);
      assert.equal(created.ok, true, JSON.stringify(created));
      // 同一原号原样重放：回执仍是同一建档事实，revision 不动、不新增寄样
      const before = await readDoc();
      const replay = await call(buyer, 'saveSample', [fields, '', request, intent]);
      assert.equal(replay.ok, true, JSON.stringify(replay));
      assert.equal(replay.data.status, 'committed');
      assert.equal(replay.data.id, created.data.id);
      assert.equal(replay.data.canOpen, true);
      const afterReplay = await readDoc();
      assert.equal(afterReplay.raw, before.raw);
      assert.equal(afterReplay.payload.state.samples.length, 1);
      // 停用账号后同一重放被身份层拒绝，且不产生任何新写入
      await transaction(pool, (tx) =>
        tx.query("UPDATE sys_user SET status='disabled',version=version+1 WHERE id='native-buyer'"),
      );
      const blocked = await call(buyer, 'saveSample', [fields, '', request, intent]);
      assert.equal(blocked.status, 401, JSON.stringify(blocked));
      // 「没有新写入」按业务状态与建档回执判定
      const finalDoc = await readDoc();
      const expectedUsers = afterReplay.payload.state.users.map((user: { id: string; active: boolean }) =>
        user.id === 'native-buyer' ? { ...user, active: false } : user,
      );
      assert.deepEqual(finalDoc.payload.state, { ...afterReplay.payload.state, users: expectedUsers });
      assert.deepEqual(finalDoc.payload.createRequests, afterReplay.payload.createRequests);
      assert.equal(finalDoc.payload.state.samples.length, 1);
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
