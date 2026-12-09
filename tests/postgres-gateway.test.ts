import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPool, transaction } from '../cloudfunctions/sencheWarehouse/postgres/database.mts';
import { createGateway, provisionGatewayAdmin } from '../cloudfunctions/sencheWarehouse/postgres/gateway.mts';
import { migrate } from '../cloudfunctions/sencheWarehouse/postgres/migrate.mts';

const require = createRequire(import.meta.url);
const { createHandler, WORKSPACE_ID, APP_ID } = require('../cloudfunctions/sencheWarehouse/handler.js');
test(
  'mini gateway verifies bootstrap phone, preserves independent sample edits and denies a stale authorization',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'senche_gateway_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      const gateway = createGateway(pool, WORKSPACE_ID);
      const OPENID = 'o-test-gateway-admin';
      const identity = createHash('sha256').update(OPENID).digest('hex');
      const secret = 'fixture'.repeat(8);
      const phone = '13800000001';
      const phoneHmac = require('../cloudfunctions/sencheWarehouse/membership.js').phoneLookupKey(phone, secret);
      const admin = { identityDigest: identity, phoneHmac, maskedPhone: '138****0001' };
      assert.equal(await provisionGatewayAdmin(pool, admin, WORKSPACE_ID), true);
      assert.equal(await provisionGatewayAdmin(pool, admin, WORKSPACE_ID), false);
      let writes = 0;
      let concurrent = false;
      let arrivals = 0;
      let release!: () => void;
      const simultaneous = new Promise<void>((resolve) => {
        release = resolve;
      });
      const handler = createHandler({
        read: async (...args: Parameters<typeof gateway.readWarehouse>) => {
          const result = await gateway.readWarehouse(...args);
          if (concurrent && args[0] === 'saveSample') {
            if (++arrivals === 2) release();
            await simultaneous;
          }
          return result;
        },
        commit: (v: number, p: string) => {
          writes++;
          return gateway.commitWarehouse(v, p);
        },
        warehousePayloadLimit: Infinity,
        phoneSecret: secret,
        getPhoneNumber: async () => ({ countryCode: '86', purePhoneNumber: phone }),
      });
      const call = (action: string, args: unknown[] = []) =>
        gateway.run(async () => handler({ action, args }, { OPENID, APPID: APP_ID, ENV: 'fixture' }));
      assert.equal((await call('joinStatus')).data.status, 'phoneRequired');
      assert.equal((await call('loginPhone', ['fixture-code'])).ok, true);
      assert.equal((await call('joinStatus')).data.status, 'active');
      const seeded = await gateway.run(async () => {
        const doc = (await gateway.readWarehouse())!;
        const payload = JSON.parse(doc.payload);
        payload.state.types = [
          { id: 'type-a', name: '款', code: 'T1', ownerId: 'system-bootstrap', nextUnit: 0 },
        ];
        payload.state.parcels = [{ id: 'parcel-a', carrier: '测试', trackingNo: 'T1' }];
        payload.state.samples = ['sample-a', 'sample-b'].map((id) => ({
          id,
          name: id,
          code: id,
          images: [],
          quantity: 1,
          settled: false,
          supplier: '供货厂',
          typeId: 'type-a',
          ownerId: 'system-bootstrap',
          submitterId: 'system-bootstrap',
          status: 'pending',
          category: ['家居生活', '杯壶器皿'],
          categoryId: 'initial-category-0-0',
          parcelId: 'parcel-a',
          carrier: '测试',
          trackingNo: 'T1',
        }));
        return gateway.commitWarehouse(doc.revision, JSON.stringify(payload));
      });
      assert.equal(seeded, true);
      const detail = await call('getSample', ['sample-a']);
      assert.equal(detail.ok, true, JSON.stringify(detail));
      assert.equal(detail.data.sample.name, 'sample-a');
      await gateway.run(async () => {
        const scoped = await gateway.readWarehouse('getSample', ['sample-a'], identity);
        const projection = JSON.parse(scoped!.payload);
        assert.deepEqual(
          projection.state.samples.map((x: { id: string }) => x.id),
          ['sample-a'],
        );
      });
      const singlePool = createPool({ DATABASE_URL: url.href, PG_POOL_MAX: '1' });
      try {
        const single = createGateway(singlePool, WORKSPACE_ID);
        const template = createHash('sha256')
          .update(JSON.stringify([WORKSPACE_ID, 'template', '']))
          .digest('hex');
        await single.run(async () => {
          const doc = (await single.readWarehouse())!;
          doc.authorize(identity, 'system-bootstrap', phoneHmac);
          assert.equal(await single.workflowStore.read(template), null);
          assert.equal(
            await single.workflowStore.insert(template, {
              revision: 1,
              state: { draft: null, published: null },
              receipts: [],
            }),
            true,
          );
        });
        await single.run(async () => {
          const doc = (await single.readWarehouse())!;
          doc.authorize(identity, 'system-bootstrap', phoneHmac);
          assert.equal((await single.workflowStore.read(template))?.revision, 1);
          assert.equal(await single.quotaStore.commit(0, { reserved: 1 }), true);
          assert.deepEqual(await single.quotaStore.read(), { revision: 1, quota: { reserved: 1 } });
          await single.exportJournal.insert('fixture-export', { status: 'ready' });
          assert.deepEqual(await single.exportJournal.read('fixture-export'), { status: 'ready' });
        });
      } finally {
        await singlePool.end();
      }
      writes = 0;
      concurrent = true;
      const responses = await Promise.all(
        ['sample-a', 'sample-b'].map((id) => call('saveSample', [{ name: 'edited ' + id }, id])),
      );
      concurrent = false;
      for (const result of responses) assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(writes, 2, 'unrelated writers each commit on their first attempt');
      for (const id of ['sample-a', 'sample-b'])
        assert.equal((await call('getSample', [id])).data.sample.name, 'edited ' + id);
      await gateway.run(async () => {
        const doc = (await gateway.readWarehouse('getOrCreateSampleQr', ['sample-a'], identity))!;
        doc.authorize(identity, 'system-bootstrap', phoneHmac);
        const payload = JSON.parse(doc.payload);
        payload.sampleQrTokens['sample-a'] = 'a'.repeat(32);
        await transaction(pool, (tx) =>
          tx.query('UPDATE sys_mp_allowlist SET active=false,version=version+1 WHERE phone_hmac=$1', [
            phoneHmac,
          ]),
        );
        assert.equal(await gateway.commitWarehouse(doc.revision, JSON.stringify(payload)), false);
      });
      assert.equal((await call('getSample', ['sample-a'])).code, 'PHONE_NOT_ALLOWED');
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
