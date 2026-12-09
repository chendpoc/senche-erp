import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { createGateway, provisionGatewayAdmin } from '../cloudfunctions/sencheWarehouse/postgres/gateway.mts';
import { handleBusinessRequest } from '../cloudfunctions/sencheWarehouse/postgres/bff.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';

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
  'duplicate create with the same actor request id replays one receipt; disabling the allowlist blocks the retry without a new write',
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
      });
      const handler = createHandler({
        read: gateway.readWarehouse,
        commit: gateway.commitWarehouse,
        warehousePayloadLimit: Infinity,
        // 显式签名密钥：契约只关注建档回执，不依赖环境标识派生密钥
        env: { SENCHE_WAREHOUSE_SIGNING_KEY: 'shared-contract-key'.repeat(4) },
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
      const a = await call(admin, '', 'auth.mpBindPhone', [{ code: 'admin-code' }]);
      const b = await call(buyer, '', 'auth.mpBindPhone', [{ code: 'buyer-code' }]);
      assert.equal(a.ok, true, JSON.stringify(a));
      assert.equal(b.ok, true, JSON.stringify(b));
      const token = b.data.access_token;
      // 本轮范围从落库 payload 取成员映射：与客户端每次建档动作确认的范围一致
      // PG 的 revision 是每次读取生成的乐观锁令牌，不作为状态判据；逐字节比对已落库 payload
      const readDoc = () =>
        gateway.run(async () => {
          const doc = (await gateway.readWarehouse())!;
          return { raw: doc.payload, payload: JSON.parse(doc.payload) };
        });
      const seeded = await readDoc();
      const memberId = seeded.payload.members[hash(buyer)];
      assert.ok(memberId, 'buyer member mapping after bind');
      const scope = { id: WORKSPACE_ID, memberId, accountId: hash(buyer) };
      const request = 'create-shared-pg-000001';
      const intent = { intent: 'createNew', scope };
      const created = await call(buyer, token, 'saveSample', [fields, '', request, intent]);
      assert.equal(created.ok, true, JSON.stringify(created));
      // 同一原号原样重放：回执仍是同一建档事实，revision 不动、不新增寄样
      const before = await readDoc();
      const replay = await call(buyer, token, 'saveSample', [fields, '', request, intent]);
      assert.equal(replay.ok, true, JSON.stringify(replay));
      assert.equal(replay.data.status, 'committed');
      assert.equal(replay.data.id, created.data.id);
      assert.equal(replay.data.canOpen, true);
      const afterReplay = await readDoc();
      assert.equal(afterReplay.raw, before.raw);
      assert.equal(afterReplay.payload.state.samples.length, 1);
      // 停用白名单后同一重放被凭据层拒绝，且不产生任何新写入
      await transaction(pool, (tx) =>
        tx.query("UPDATE sys_mp_allowlist SET active=false,version=version+1 WHERE id='buyer'"),
      );
      const blocked = await call(buyer, token, 'saveSample', [fields, '', request, intent]);
      assert.equal(blocked.status, 401, JSON.stringify(blocked));
      // 白名单停用会同步投影到 payload 的 phoneAllowlist 标记，那不是业务写入；
      // 「没有新写入」按业务状态与建档回执判定
      const finalDoc = await readDoc();
      assert.deepEqual(finalDoc.payload.state, afterReplay.payload.state);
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
