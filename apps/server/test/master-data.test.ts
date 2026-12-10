import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { createPool } from '@senche/warehouse/postgres/database';
import { migrate } from '@senche/warehouse/postgres/migrate';
import { writeFingerprint } from '../src/store.js';

type Row = Record<string, unknown>;
type Result = Row & { id: string; version: number; rows: Row[] };

test(
  'Stage 2 master data: SQL-enforced CRUD, validation, cycles, shelf locks, idempotency',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async (t) => {
    const url = new URL(process.env.PG_TEST_URL!);
    const control = createPool({ DATABASE_URL: url.href });
    const db = 'nest_master_' + randomBytes(7).toString('hex');
    await control.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    const workspace = '65bfcd63b4754c74';
    const phoneSecret = 'fixture-master-secret'.repeat(3);
    const call = async (operation: string, input: Row, uid = 'mgr'): Promise<Result> => {
      const {
        rows: [r],
      } = await pool.query('SELECT senche.stage_master_v1($1,$2,$3::jsonb) AS data', [
        uid,
        operation,
        JSON.stringify(input),
      ]);
      return r.data;
    };
    const rejected = async (code: string, operation: string, input: Row, uid = 'mgr') => {
      await assert.rejects(
        call(operation, input, uid),
        (error: unknown) => {
          const e = error as { code: string; message: string };
          assert.equal(e.code, 'P0001', JSON.stringify(e));
          return e.message === code;
        },
        'expected ' + code,
      );
    };
    try {
      await migrate(pool);
      await pool.query('INSERT INTO senche.gateway_workspace(workspace_id) VALUES($1)', [
        workspace,
      ]);
      await pool.query(`INSERT INTO senche.sys_user(id,name,dept_id,status) VALUES
      ('mgr','仓储主管','root','active'),('op','仓管员','root','active'),
      ('buyer','外部买手','root','active'),('off','停用账号','root','disabled')`);
      await pool.query(`INSERT INTO senche.sys_user_role(id,user_id,role_id) VALUES
      ('ur-mgr','mgr','warehouse_manager'),('ur-op','op','warehouse_operator'),
      ('ur-buyer','buyer','external_buyer'),('ur-off','off','warehouse_manager')`);

      await t.test('category tree CRUD, validation and authorization', async () => {
        const root = await call('master.categories.create', {
          name: '包装物料',
          codePrefix: 'PACK',
        });
        assert.equal(root.version, 1);
        const food = await call('master.categories.create', {
          name: '休闲食品',
          codePrefix: 'FOOD',
          isFood: true,
        });
        const child = await call('master.categories.create', {
          name: '纸箱',
          parentId: root.id,
          codePrefix: 'BOX',
        });
        const got = await call('master.categories.get', { id: food.id });
        assert.deepEqual([got.codePrefix, got.isFood, got.parentId], ['FOOD', true, null]);
        // Reads are open to warehouse users; writes require the manage grant.
        const buyerList = await call('master.categories.list', {}, 'buyer');
        assert.equal(buyerList.rows.length, 3);
        await rejected('FORBIDDEN', 'master.categories.create', { name: '越权' }, 'buyer');
        await rejected('FORBIDDEN', 'master.categories.list', {}, 'off');
        // Operators manage shelves, not categories.
        await rejected('FORBIDDEN', 'master.categories.create', { name: '越权' }, 'op');
        // Validation: shapes, unknown keys, prefix pattern, duplicate prefix.
        await rejected('INVALID_ARGUMENT', 'master.categories.create', { name: 'x', bogus: 1 });
        await rejected('INVALID_ARGUMENT', 'master.categories.create', {
          name: 'x',
          codePrefix: 'bad!',
        });
        await rejected('INVALID_ARGUMENT', 'master.categories.create', { name: '  ' });
        await rejected('INVALID_ARGUMENT', 'master.categories.create', {
          name: 'x',
          isFood: 'yes',
        });
        await rejected('ALREADY_EXISTS', 'master.categories.create', {
          name: '重复前缀',
          codePrefix: 'PACK',
        });
        await rejected('INVALID_ARGUMENT', 'master.categories.list', { page: 0 });
        await rejected('FORBIDDEN', 'master.categories.get', { id: 'missing' });
        // Versioned update and stale-version rejection.
        const renamed = await call('master.categories.update', {
          id: child.id,
          version: 1,
          name: '瓦楞纸箱',
        });
        assert.equal(renamed.version, 2);
        await rejected('CONFLICT_VERSION_MISMATCH', 'master.categories.update', {
          id: child.id,
          version: 1,
          name: ' stale ',
        });
        await rejected('INVALID_ARGUMENT', 'master.categories.update', {
          id: child.id,
          version: 2,
        });
        // Cycles are rejected: self, descendant and missing parents alike.
        await rejected('INVALID_ARGUMENT', 'master.categories.update', {
          id: root.id,
          version: 1,
          parentId: root.id,
        });
        await rejected('INVALID_ARGUMENT', 'master.categories.update', {
          id: root.id,
          version: 1,
          parentId: child.id,
        });
        await rejected('INVALID_ARGUMENT', 'master.categories.update', {
          id: child.id,
          version: 2,
          parentId: 'missing',
        });
        // Reparenting to null lifts the node back to the roots.
        const lifted = await call('master.categories.update', {
          id: child.id,
          version: 2,
          parentId: null,
        });
        assert.equal(lifted.version, 3);
        assert.equal((await call('master.categories.get', { id: child.id })).parentId, null);
        await call('master.categories.update', { id: child.id, version: 3, parentId: root.id });
        // Lookup feeds dropdowns; list filters by parent and search.
        const lookup = await call('master.categories.lookup', {});
        assert.equal(lookup.rows.length, 3);
        const roots = await call('master.categories.list', { parentId: null });
        assert.deepEqual(roots.rows.map((r: Row) => r.id).sort(), [food.id, root.id].sort());
        const searched = await call('master.categories.list', { search: '纸箱' });
        assert.deepEqual(
          searched.rows.map((r: Row) => r.id),
          [child.id],
        );
        // Delete is blocked by children and by referencing samples.
        await rejected('INVALID_ARGUMENT', 'master.categories.delete', { id: root.id, version: 1 });
        await pool.query(
          "INSERT INTO senche.biz_sample(id,code,name,status,category_id) VALUES('master-sample','S-MASTER-1','样品','pending',$1)",
          [child.id],
        );
        await rejected('INVALID_ARGUMENT', 'master.categories.delete', {
          id: child.id,
          version: 4,
        });
        await pool.query("DELETE FROM senche.biz_sample WHERE id='master-sample'");
        const gone = await call('master.categories.delete', { id: child.id, version: 4 });
        assert.equal(gone.version, 5);
        assert.equal((await call('master.categories.list', {})).rows.length, 2);
        // A freed prefix can be reused after the soft delete.
        await call('master.categories.create', { name: '新纸箱', codePrefix: 'BOX' });
      });

      await t.test('concurrent category moves cannot form a cycle', async () => {
        const a = (await call('master.categories.create', { name: '并发甲' })).id;
        const b = (await call('master.categories.create', { name: '并发乙' })).id;
        const results = await Promise.allSettled([
          call('master.categories.update', { id: a, version: 1, parentId: b }),
          call('master.categories.update', { id: b, version: 1, parentId: a }),
        ]);
        const fulfilled = results.filter((r) => r.status === 'fulfilled');
        const rejectedMoves = results.filter((r) => r.status === 'rejected');
        assert.equal(fulfilled.length, 1, JSON.stringify(results));
        assert.equal(rejectedMoves.length, 1);
        assert.equal(
          (rejectedMoves[0] as PromiseRejectedResult).reason.message,
          'INVALID_ARGUMENT',
        );
        const {
          rows: [ta],
        } = await pool.query('SELECT parent_id FROM senche.biz_category WHERE id=$1', [a]);
        const {
          rows: [tb],
        } = await pool.query('SELECT parent_id FROM senche.biz_category WHERE id=$1', [b]);
        assert.ok(!(ta.parent_id === b && tb.parent_id === a), 'the tree must stay acyclic');
      });

      await t.test('shelf lifecycle, occupancy guard and inbound lock sharing', async () => {
        const shelf = await call('master.shelves.create', {
          code: 'A-01',
          name: '一区一号',
          area: '一区',
        });
        const got = await call('master.shelves.get', { id: shelf.id });
        assert.equal(got.warehouseId, workspace);
        assert.equal(got.enabled, true);
        assert.equal(got.stockCount, 0);
        await rejected('INVALID_ARGUMENT', 'master.shelves.create', {
          code: 'A-02',
          name: '错仓',
          warehouseId: '0000000000000000',
        });
        await rejected('ALREADY_EXISTS', 'master.shelves.create', {
          code: 'A-01',
          name: '重复编码',
        });
        await rejected('INVALID_ARGUMENT', 'master.shelves.create', { name: '缺编码' });
        // Operators hold the shelf manage grant.
        const renamed = await call(
          'master.shelves.update',
          { id: shelf.id, version: 1, name: '一区一号架' },
          'op',
        );
        assert.equal(renamed.version, 2);
        // Buyers cannot write shelves.
        await rejected(
          'FORBIDDEN',
          'master.shelves.create',
          { code: 'B-01', name: '越权' },
          'buyer',
        );
        // Occupy the shelf: disable and delete must both be refused.
        await pool.query(
          "INSERT INTO senche.biz_sample(id,code,name,status) VALUES('shelf-sample','S-SHELF-1','在库样','stored')",
        );
        await pool.query(
          "INSERT INTO senche.biz_sample_unit(id,sample_id,shelf_id,status) VALUES('shelf-unit','shelf-sample',$1,'stored')",
          [shelf.id],
        );
        assert.equal((await call('master.shelves.get', { id: shelf.id })).stockCount, 1);
        await rejected('INVALID_ARGUMENT', 'master.shelves.update', {
          id: shelf.id,
          version: 2,
          enabled: false,
        });
        await rejected('INVALID_ARGUMENT', 'master.shelves.delete', { id: shelf.id, version: 2 });
        await pool.query(
          "UPDATE senche.biz_sample_unit SET deleted_at=now() WHERE id='shelf-unit'",
        );
        const disabled = await call('master.shelves.update', {
          id: shelf.id,
          version: 2,
          enabled: false,
        });
        assert.equal(disabled.version, 3);
        // Disabled shelves drop out of the inbound lookup but stay manageable in lists.
        assert.equal((await call('master.shelves.lookup', {})).rows.length, 0);
        assert.equal((await call('master.shelves.list', { enabled: false })).rows.length, 1);
        await rejected('CONFLICT_VERSION_MISMATCH', 'master.shelves.delete', {
          id: shelf.id,
          version: 2,
        });
        const gone = await call('master.shelves.delete', { id: shelf.id, version: 3 });
        assert.equal(gone.version, 4);
        // An inbound-style FOR SHARE on the shelf serializes against the disable.
        const second = await call('master.shelves.create', {
          code: 'B-01',
          name: '二区一号',
          area: '二区',
        });
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const {
            rows: [held],
          } = await client.query(
            'SELECT id FROM senche.biz_shelf WHERE id=$1 AND enabled AND deleted_at IS NULL FOR SHARE',
            [second.id],
          );
          assert.ok(held);
          let settled = false;
          const pending = call('master.shelves.update', {
            id: second.id,
            version: 1,
            enabled: false,
          }).then((r) => {
            settled = true;
            return r;
          });
          await new Promise((resolve) => setTimeout(resolve, 400));
          assert.equal(settled, false, 'disable must wait behind the inbound shelf share lock');
          await client.query('COMMIT');
          assert.equal((await pending).version, 2);
          assert.equal(settled, true);
        } finally {
          client.release();
        }
      });

      await t.test('supplier master data lifecycle', async () => {
        await pool.query(
          "INSERT INTO senche.biz_material_upload(id,actor_id,object_key,mime,bytes) VALUES('master-licence','mgr','cloud/licence.pdf','application/pdf',100)",
        );
        const supplier = await call('master.suppliers.create', {
          name: '森澈纸业',
          creditCode: '91110108MA01C8Y45T',
          factoryAddress: '上海市松江区',
          contactName: '王工',
          qualifications: ['cloud/licence.pdf'],
          riskStatus: 'normal',
        });
        assert.equal(supplier.version, 1);
        const got = await call('master.suppliers.get', { id: supplier.id });
        await rejected('FORBIDDEN', 'master.suppliers.get', { id: supplier.id }, 'buyer');
        await rejected('FORBIDDEN', 'master.suppliers.list', {}, 'buyer');
        assert.equal(
          (await call('master.suppliers.lookup', {}, 'buyer')).rows[0].contactName,
          undefined,
        );
        assert.equal(got.riskStatus, 'normal');
        assert.deepEqual(got.qualifications, ['cloud/licence.pdf']);
        await rejected('INVALID_ARGUMENT', 'master.suppliers.create', {
          name: '坏信用码',
          creditCode: '123',
        });
        await rejected('INVALID_ARGUMENT', 'master.suppliers.create', {
          name: '坏风险',
          riskStatus: 'unknown',
        });
        await rejected('INVALID_ARGUMENT', 'master.suppliers.create', {
          name: '坏附件',
          qualifications: 'not-an-array',
        });
        await rejected('INVALID_ARGUMENT', 'master.suppliers.create', {
          name: '坏附件项',
          qualifications: ['bad file!'],
        });
        await rejected('INVALID_ARGUMENT', 'master.suppliers.create', {
          name: '坏电话',
          contactPhone: 'abc',
        });
        await rejected('ALREADY_EXISTS', 'master.suppliers.create', {
          name: '重码',
          creditCode: '91110108MA01C8Y45T',
        });
        // Only manager-level roles maintain suppliers.
        await rejected('FORBIDDEN', 'master.suppliers.create', { name: '越权' }, 'op');
        // Risk transitions drive submission reuse: blacklisted leaves the lookup.
        const risky = await call('master.suppliers.create', {
          name: '观察供应商',
          riskStatus: 'risky',
        });
        assert.equal((await call('master.suppliers.lookup', {})).rows.length, 2);
        const banned = await call('master.suppliers.update', {
          id: supplier.id,
          version: 1,
          riskStatus: 'blacklisted',
        });
        assert.equal(banned.version, 2);
        const lookup = await call('master.suppliers.lookup', {});
        assert.deepEqual(
          lookup.rows.map((r: Row) => r.id),
          [risky.id],
        );
        const blacklisted = await call('master.suppliers.list', { riskStatus: 'blacklisted' });
        assert.deepEqual(
          blacklisted.rows.map((r: Row) => r.id),
          [supplier.id],
        );
        await rejected('INVALID_ARGUMENT', 'master.suppliers.list', { riskStatus: 'unknown' });
        const searched = await call('master.suppliers.list', { search: 'MA01C8Y45T' });
        assert.deepEqual(
          searched.rows.map((r: Row) => r.id),
          [supplier.id],
        );
        await rejected('CONFLICT_VERSION_MISMATCH', 'master.suppliers.update', {
          id: supplier.id,
          version: 1,
          riskStatus: 'normal',
        });
        const gone = await call('master.suppliers.delete', { id: supplier.id, version: 2 });
        assert.equal(gone.version, 3);
        await rejected('FORBIDDEN', 'master.suppliers.get', { id: supplier.id });
        // The credit code is free again after the soft delete.
        await call('master.suppliers.create', {
          name: '新森澈纸业',
          creditCode: '91110108MA01C8Y45T',
        });
      });

      await t.test('shared dispatcher applies idempotency and audit to master writes', async () => {
        const input = { name: '幂等品类', codePrefix: 'IDEM' };
        const key = 'master-idem-' + randomBytes(4).toString('hex');
        const dispatch = (op: string, body: Row, k: string | null, fp: string | null) =>
          pool
            .query('SELECT senche.stage_material_v1($1,$2,$3,$4,$5::jsonb,$6,$7) AS data', [
              workspace,
              'mgr',
              'web',
              op,
              JSON.stringify(body),
              k,
              fp,
            ])
            .then((r) => r.rows[0].data);
        const fingerprint = writeFingerprint(input, phoneSecret);
        const first = await dispatch('master.categories.create', input, key, fingerprint);
        const replay = await dispatch('master.categories.create', input, key, fingerprint);
        assert.deepEqual(replay, first);
        const {
          rows: [dup],
        } = await pool.query(
          "SELECT count(*)::int n FROM senche.biz_category WHERE name='幂等品类' AND deleted_at IS NULL",
        );
        assert.equal(dup.n, 1);
        const {
          rows: [audit],
        } = await pool.query(
          'SELECT count(*)::int n FROM senche.sys_audit_log WHERE action=$1 AND object_id=$2',
          ['master.categories.create', first.id],
        );
        assert.equal(audit.n, 1);
        // Same key with a different payload conflicts; a missing key is refused.
        const changed = { name: '幂等品类改', codePrefix: 'IDEM' };
        await assert.rejects(
          dispatch(
            'master.categories.create',
            changed,
            key,
            writeFingerprint(changed, phoneSecret),
          ),
          (e: unknown) => (e as Error).message === 'IDEMPOTENCY_CONFLICT',
        );
        await assert.rejects(
          dispatch('master.categories.create', { name: '无键品类' }, null, null),
          (e: unknown) => (e as Error).message === 'INVALID_IDEMPOTENCY_KEY',
        );
        // Reads pass through without a key and must reject one.
        const read = await dispatch('master.categories.get', { id: first.id }, null, null);
        assert.equal(read.codePrefix, 'IDEM');
        await assert.rejects(
          dispatch('master.categories.get', { id: first.id }, key, fingerprint),
          (e: unknown) => (e as Error).message === 'INVALID_ARGUMENT',
        );
      });
    } finally {
      await pool.end();
      await control.query('DROP DATABASE ' + db);
      await control.end();
    }
  },
);
