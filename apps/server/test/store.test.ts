import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPool, transaction } from '@senche/warehouse/postgres/database';
import { migrate, migrationDirectory } from '@senche/warehouse/postgres/migrate';
import { idempotentWrite, consumeBridgeJti } from '../src/store.js';
import { createAuthCache } from '../src/store-cache.js';

test(
  'PostgreSQL grants one idempotent write to concurrent requests, rolls back failures and spends bridge proofs',
  {
    skip: !process.env.PG_TEST_URL,
  },
  async () => {
    const url = new URL(process.env.PG_TEST_URL!);
    const admin = createPool({ DATABASE_URL: url.href });
    const db = 'v1_store_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE ' + db);
    url.pathname = '/' + db;
    const pool = createPool({ DATABASE_URL: url.href });
    try {
      await migrate(pool);
      const role =
        await pool.query(`SELECT array_agg(menu_id ORDER BY menu_id) menus FROM senche.sys_role_menu
      WHERE role_id='hr_viewer' AND deleted_at IS NULL`);
      assert.deepEqual(role.rows[0].menus, ['stats:hr:view']);
      const scope = {
        workspace: 'fixture',
        actor: 'system-bootstrap',
        operation: 'inventory.move',
        key: randomUUID(),
        fingerprintSecret: 'test-key',
        input: { item: 's1', position: 1 },
      };
      const increment = (id: string, position = 1, fail = false) =>
        transaction(pool, (tx) =>
          idempotentWrite(tx, { ...scope, key: id, input: { position, item: 's1' } }, async () => {
            const {
              rows: [row],
            } = await tx.query(
              `UPDATE sys_user SET version=version+1 WHERE id='system-bootstrap' RETURNING version`,
            );
            if (fail) throw new Error('business failure');
            return { version: Number(row.version) };
          }),
        );
      const results = await Promise.all(Array.from({ length: 8 }, () => increment(scope.key)));
      assert.deepEqual(
        results,
        Array.from({ length: 8 }, () => ({ version: 2 })),
      );
      const fromCache = await transaction(pool, (tx) =>
        idempotentWrite(tx, scope, async () => assert.fail('unexpected replay')),
      );
      assert.deepEqual(fromCache, { version: 2 });
      await assert.rejects(increment(scope.key, 2), { code: 'IDEMPOTENCY_CONFLICT', status: 409 });
      const another = randomUUID();
      await assert.rejects(increment(another, 1, true), /business failure/);
      assert.deepEqual(await increment(another), { version: 3 });
      await pool.query(
        "UPDATE senche.sys_idempotency_key SET expires_at=now()-interval '1 second'",
      );
      assert.deepEqual(await increment(scope.key, 8), { version: 4 });
      const now = Math.floor(Date.now() / 1000);
      const jti = randomUUID();
      const spend = (id: string, iat: number) =>
        transaction(pool, (tx) => consumeBridgeJti(tx, id, iat, iat + 60));
      await assert.rejects(spend(jti, now - 61), { code: 'UNAUTHORIZED' });
      const spends = await Promise.allSettled([spend(jti, now), spend(jti, now)]);
      assert.equal(spends.filter((s) => s.status === 'fulfilled').length, 1);
      await pool.query(
        'CREATE TABLE senche.wx_bridge_receipt(jti uuid PRIMARY KEY,expires_at timestamptz NOT NULL)',
      );
      await pool.query(
        await readFile(new URL('111_bridge_receipts.sql', migrationDirectory(true)), 'utf8'),
      );
      await assert.rejects(spend(jti, now), { code: 'UNAUTHORIZED' });
      const newJti = randomUUID();
      await spend(newJti, now);
      assert.equal(
        (await pool.query('SELECT jti FROM senche.wx_bridge_receipt WHERE jti=$1', [newJti]))
          .rowCount,
        1,
      );
    } finally {
      await pool.end();
      await admin.query('DROP DATABASE ' + db);
      await admin.end();
    }
  },
);

test('omitting Redis selects existing transaction-backed auth persistence', () => {
  assert.equal(createAuthCache(undefined, 'fixture'), undefined);
});

test(
  'Redis fixes the budget window and consumes each source-bound challenge once',
  {
    skip: !process.env.REDIS_TEST_URL,
  },
  async () => {
    const cache = createAuthCache(process.env.REDIS_TEST_URL, randomUUID())!;
    try {
      assert.deepEqual(
        await Promise.all([cache.attempts('bucket', 1), cache.attempts('bucket', 1)]),
        [1, 2],
      );
      await cache.putChallenge('id', 's1', 'digest');
      assert.equal(await cache.takeChallenge('id', 's2'), undefined);
      assert.deepEqual(
        await Promise.all([cache.takeChallenge('id', 's1'), cache.takeChallenge('id', 's1')]),
        ['digest', undefined],
      );
      await new Promise((resolve) => setTimeout(resolve, 1100));
      assert.equal(await cache.attempts('bucket', 1), 1);
    } finally {
      cache.close();
    }
  },
);
