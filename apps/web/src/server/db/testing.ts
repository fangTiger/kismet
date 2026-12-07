import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { Database } from './client';
import * as schema from './schema';

export async function createTestDb(): Promise<{
  db: Database;
  close(): Promise<void>;
}> {
  const client = new PGlite();
  try {
    const db = drizzle(client, { schema });
    const migrationsFolder = fileURLToPath(
      new URL('../../../drizzle/', import.meta.url),
    );
    await migrate(db, { migrationsFolder });
    return { db, close: () => client.close() };
  } catch (error) {
    await client.close();
    throw error;
  }
}
