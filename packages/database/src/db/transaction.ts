import type { Pool, PoolClient } from 'pg';

const transactionScope = Symbol('postgres transaction');
export type TransactionContext = Pick<PoolClient, 'query'> & { readonly [transactionScope]: true };

// Caller owns BEGIN/COMMIT/ROLLBACK when a request spans multiple handler callbacks.
export function createTransactionContext(client: PoolClient): TransactionContext {
  return { query: client.query.bind(client), [transactionScope]: true };
}

export async function withTransaction<T>(pool: Pool, run: (context: TransactionContext) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL search_path TO senche, pg_catalog');
    const result = await run(createTransactionContext(client));
    const outcome = await client.query('COMMIT');
    if (outcome.command !== 'COMMIT') throw new Error('PostgreSQL transaction rolled back');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}
