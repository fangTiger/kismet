import { lt, sql } from 'drizzle-orm';
import type { Database } from './client';
import { rateLimitCounters } from './schema';

/** 按分钟在数据库原子计数，超限时保持计数上限。 */
export async function takeRateLimit(
  db: Database,
  scope: string,
  subject: string,
  now: Date,
  limit: number,
) {
  const windowStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const expiresAt = new Date(windowStart.getTime() + 120_000);
  const rows = await db
    .insert(rateLimitCounters)
    .values({ scope, subject, windowStart, count: 1, expiresAt })
    .onConflictDoUpdate({
      target: [
        rateLimitCounters.scope,
        rateLimitCounters.subject,
        rateLimitCounters.windowStart,
      ],
      set: { count: sql`${rateLimitCounters.count} + 1` },
      setWhere: lt(rateLimitCounters.count, limit),
    })
    .returning({ count: rateLimitCounters.count });
  return rows.length > 0;
}
