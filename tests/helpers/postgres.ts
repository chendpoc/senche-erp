import { randomUUID } from 'node:crypto';
import type { Actor } from '../../cloudfunctions/sencheWarehouse/postgres/rbac-access.ts';
import { type TransactionContext, createPool } from '../../cloudfunctions/sencheWarehouse/postgres/database.ts';

export async function withIsolatedPg(run: (pool: ReturnType<typeof createPool>) => Promise<void>) {
  const url = new URL(process.env.PG_TEST_URL!);
  const database = 'senche_test_' + randomUUID().replaceAll('-', '');
  const control = createPool({ DATABASE_URL: url.href });
  try {
    await control.query('CREATE DATABASE ' + database);
    try {
      url.pathname = '/' + database;
      const pool = createPool({ DATABASE_URL: url.href });
      try {
        await run(pool);
      } finally {
        await pool.end();
      }
    } finally {
      await control.query('DROP DATABASE ' + database);
    }
  } finally {
    await control.end();
  }
}

export function createTestActor(overrides: Partial<Actor> = {}): Actor {
  return { userId: 'system-bootstrap', clientScope: 'web', ...overrides };
}

export async function createTestSample(tx: TransactionContext, sample: {
  id: string;
  code: string;
  name: string;
  status: string;
  ownerId: string;
}) {
  await tx.query('INSERT INTO biz_sample(id,code,name,status,owner_id) VALUES($1,$2,$3,$4,$5)',
    [sample.id, sample.code, sample.name, sample.status, sample.ownerId]);
}
