import { runtimeEnvironment } from '../config/env.ts';
import pg from 'pg';
import { z } from 'zod';
import type { Pool } from 'pg';

const port = z.coerce.number().int().min(1).max(65535);
const connection = z.object({
  PG_PORT: port.default(5432),
  PG_POOL_MAX: z.coerce.number().int().min(1).max(100).default(5),
  PG_SSL: z.enum(['true', 'false']).optional(),
  DATABASE_URL: z.string().url().optional(),
  PG_HOST: z.string().min(1).optional(),
  PG_DATABASE: z.string().min(1).optional(),
  PG_USER: z.string().min(1).optional(),
  PG_PASSWORD: z.string().min(1).optional(),
});

export function createPool(environment: NodeJS.ProcessEnv = runtimeEnvironment()): Pool {
  const parsed = connection.safeParse(environment);
  if (!parsed.success) throw new Error('Invalid PostgreSQL configuration');
  const config = parsed.data;
  if (!config.DATABASE_URL && !(config.PG_HOST && config.PG_DATABASE && config.PG_USER && config.PG_PASSWORD)) {
    throw new Error('Missing PostgreSQL connection configuration');
  }
  return new pg.Pool({
    ...(config.DATABASE_URL ? { connectionString: config.DATABASE_URL } : {
      host: config.PG_HOST, database: config.PG_DATABASE, user: config.PG_USER,
      password: config.PG_PASSWORD, port: config.PG_PORT,
    }),
    ...(config.PG_SSL === undefined ? {} : { ssl: config.PG_SSL === 'true' && { rejectUnauthorized: true } }),
    max: config.PG_POOL_MAX, connectionTimeoutMillis: 5000,
  });
}

export { createTransactionContext, withTransaction, withTransaction as transaction } from './db/transaction.ts';
export type { TransactionContext } from './db/transaction.ts';
