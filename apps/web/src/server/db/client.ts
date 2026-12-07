import { Pool } from '@neondatabase/serverless';
import { drizzle } from 'drizzle-orm/neon-serverless';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { databaseErrorDetails, logServerError } from 'kismet-sdk/server';
import * as schema from './schema';

export type Database = PgDatabase<PgQueryResultHKT, typeof schema>;
export type DatabaseTransaction = Parameters<
  Parameters<Database['transaction']>[0]
>[0];

/** 每次调用拥有独立连接池，调用者须等待回调中的全部数据库操作。 */
export async function withDb<T>(fn: (db: Database) => Promise<T>): Promise<T> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('未配置数据库连接');
  const pool = new Pool({ connectionString });
  try {
    return await fn(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

/** 仅用于无副作用的读取。每次尝试由调用方重新打开数据库上下文。 */
export async function retryDbRead<T>(
  read: () => Promise<T>,
  isDatabaseFailure = (_error: unknown) => true,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (
      !isDatabaseFailure(error) ||
      databaseErrorDetails(error, true)?.category !== 'connection'
    ) {
      throw error;
    }
    logServerError('database', 'retry-read', error, {
      database: true,
      level: 'warn',
    });
    return read();
  }
}

export function withReadSnapshot<T>(
  load: (db: Database) => Promise<T>,
  useDb = withDb,
): Promise<T> {
  return retryDbRead(() =>
    useDb((db) =>
      db.transaction(load, {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      }),
    ),
  );
}
