import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createPool } from '@senche/database/database';
import { migrate } from '@senche/database/migrate';

test(
  'sample submission, SELF scope, freight, pool transitions and atomic reassignment preserve original attribution',
  { skip: !process.env.PG_TEST_URL },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'sample_stage_' + randomBytes(8).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const read = new Set(['list', 'detail', 'quick', 'pool']);
    async function act(
      actor: string,
      op: string,
      data: Record<string, unknown>,
      key = randomUUID(),
    ) {
      const result = await pool.query(
        'SELECT senche.stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS result',
        [
          workspace,
          actor,
          actor === 'system-bootstrap' ? 'web' : 'miniprogram',
          'samples.' + op,
          data,
          read.has(op) ? null : key,
          read.has(op) ? null : createHash('sha256').update(JSON.stringify(data)).digest('hex'),
        ],
      );
      return result.rows[0].result;
    }
    try {
      await migrate(pool);
      await pool.query(`INSERT INTO senche.gateway_workspace(workspace_id) VALUES ('65bfcd63b4754c74');
        UPDATE senche.sys_user SET status='active' WHERE id='system-bootstrap';
        INSERT INTO senche.sys_user(id,name,status,dept_id) VALUES ('first','First','active','root'),('next','Next','active','root'),('internal','Internal','active','root');
        INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES ('first-role','first','external_buyer'),('next-role','next','external_buyer'),
          ('internal-role','internal','internal_buyer'),('warehouse-grant','internal','warehouse_sample_reader');
        INSERT INTO senche.biz_category(id,name,code_prefix) VALUES ('food','Food','FOD');
        INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes) VALUES
          ('p1','first','p1.jpg','image/jpeg',20), ('p2','first','p2.jpg','image/jpeg',20);
        INSERT INTO senche.biz_supplier(id,name) VALUES ('supplier','Supplier');`);
      const input = {
        name: 'Sample',
        categoryId: 'food',
        supplierId: 'supplier',
        deliveryMode: 'courier',
        material: { quantity: 2, referencePrice: 9, notes: '350 ml', productImages: ['p1.jpg'] },
      };
      const key = randomUUID();
      const [sample, replay] = await Promise.all([
        act('first', 'create', input, key),
        act('first', 'create', input, key),
      ]);
      assert.deepEqual(replay, sample);
      await assert.rejects(
        act('first', 'create', { ...input, name: 'Changed' }, key),
        /IDEMPOTENCY_CONFLICT/,
      );
      await assert.rejects(
        act('first', 'create', {
          ...input,
          material: { ...input.material, productImages: ['foreign-file'] },
        }),
        /FORBIDDEN/,
      );
      assert.equal((await act('next', 'list', {})).rows.length, 0);
      assert.equal((await act('internal', 'list', {})).rows.length, 1);
      await assert.rejects(
        act('internal', 'supplement', {
          id: sample.id,
          version: 1,
          carrier: 'SF',
          trackingNumber: '123',
        }),
        /FORBIDDEN/,
      );
      await assert.rejects(act('next', 'detail', { id: sample.id }), /NOT_FOUND/);
      await assert.rejects(
        act('next', 'supplement', {
          id: sample.id,
          version: 1,
          carrier: 'SF',
          trackingNumber: '123',
        }),
        /FORBIDDEN/,
      );
      await act('first', 'supplement', {
        id: sample.id,
        version: 1,
        carrier: 'SF',
        trackingNumber: '123',
      });
      const detail = await act('first', 'detail', { id: sample.id });
      assert.deepEqual(await act('first', 'quick', { code: sample.code }), detail);
      assert.deepEqual((await act('first', 'list', {})).rows, [detail]);
      assert.equal(detail.trackingNumber, '123');
      assert.equal(detail.material.quantity, 2);
      assert.equal(
        (
          await pool.query(
            "SELECT extra_data->'buyer_quoted_price' AS price FROM senche.biz_sample WHERE id=$1",
            [sample.id],
          )
        ).rows[0].price,
        9,
      );
      await act('system-bootstrap', 'archive', { id: sample.id, version: 2 });
      assert.equal((await act('first', 'list', {})).rows.length, 0);
      assert.equal((await act('first', 'pool', { minPrice: 10 })).rows.length, 0);
      assert.equal((await act('first', 'pool', { maxPrice: 10 })).rows.length, 1);
      await act('system-bootstrap', 'restart', { id: sample.id, version: 3 });
      const minimal = {
        name: 'Quick',
        categoryId: 'food',
        deliveryMode: 'onsite',
        material: { quantity: 1, notes: '500 ml', productImages: ['p2.jpg'] },
      };
      const requestId = randomUUID();
      const quick = await act('first', 'create', minimal, requestId);
      assert.deepEqual(await act('first', 'create', minimal, requestId), quick);
      const saved = await act('first', 'detail', { id: quick.id });
      assert.equal(saved.categoryId, 'food');
      assert.equal(saved.supplierId, null);
      assert.deepEqual(saved.stockByShelf, []);
      await assert.rejects(
        act('first', 'create', { ...minimal, supplierId: 'missing' }),
        /INVALID_ARGUMENT/,
      );
      await act('system-bootstrap', 'update', {
        id: quick.id,
        version: quick.version,
        supplierId: 'supplier',
        categoryId: 'food',
      });
      const filled = await act('first', 'detail', { id: quick.id });
      assert.equal(filled.code, saved.code);
      assert.equal(filled.submitterId, 'first');
      assert.equal(filled.supplierId, 'supplier');
      const transfer = {
        fromUserId: 'first',
        toUserId: 'next',
        samples: [{ id: sample.id, version: 4 }],
      };
      await assert.rejects(act('system-bootstrap', 'reassign', transfer), /FORBIDDEN/);
      await pool.query("UPDATE senche.sys_user SET status='disabled' WHERE id='first'");
      await assert.rejects(
        act('system-bootstrap', 'reassign', {
          ...transfer,
          samples: [...transfer.samples, { id: 'zzz', version: 1 }],
        }),
        /FORBIDDEN/,
      );
      assert.equal((await act('system-bootstrap', 'detail', { id: sample.id })).ownerId, 'first');
      await act('system-bootstrap', 'reassign', transfer);
      const reassigned = await act('next', 'detail', { id: sample.id });
      assert.equal(reassigned.ownerId, 'next');
      assert.equal(reassigned.submitterId, 'first');
      await assert.rejects(
        pool.query("UPDATE senche.biz_sample SET extra_data=extra_data-'submitterId' WHERE id=$1", [
          sample.id,
        ]),
        /IMMUTABLE_SUBMITTER/,
      );
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  },
);
