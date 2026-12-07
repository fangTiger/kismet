import { and, eq, sql } from 'drizzle-orm';
import type { Database, DatabaseTransaction } from './client';
import { jobLock } from './schema';

function leaseExpiry(ttlMs: number) {
  if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0)
    throw new RangeError('租约时长必须为正整数毫秒');
  return sql`clock_timestamp() + ${ttlMs} * interval '1 millisecond'`;
}

/** 以数据库时钟判定租约，首个请求自动创建锁行。 */
export async function acquireLease(
  db: Database,
  name: string,
  holder: string,
  ttlMs: number,
): Promise<boolean> {
  const lockedUntil = leaseExpiry(ttlMs);
  const acquired = await db
    .insert(jobLock)
    .values({ name, holder, lockedUntil })
    .onConflictDoUpdate({
      target: jobLock.name,
      set: { holder, lockedUntil },
      setWhere: sql`${jobLock.lockedUntil} <= clock_timestamp()`,
    })
    .returning({ name: jobLock.name });
  return acquired.length === 1;
}

export async function renewLease(
  db: Database,
  name: string,
  holder: string,
  ttlMs: number,
): Promise<boolean> {
  const renewed = await db
    .update(jobLock)
    .set({ lockedUntil: leaseExpiry(ttlMs) })
    .where(
      and(
        eq(jobLock.name, name),
        eq(jobLock.holder, holder),
        sql`${jobLock.lockedUntil} > clock_timestamp()`,
      ),
    )
    .returning({ name: jobLock.name });
  return renewed.length === 1;
}

export async function releaseLease(
  db: Database,
  name: string,
  holder: string,
): Promise<boolean> {
  const released = await db
    .update(jobLock)
    .set({ lockedUntil: sql`clock_timestamp()` })
    .where(
      and(
        eq(jobLock.name, name),
        eq(jobLock.holder, holder),
        sql`${jobLock.lockedUntil} > clock_timestamp()`,
      ),
    )
    .returning({ name: jobLock.name });
  return released.length === 1;
}

/** 只在事务内调用，事务提交或回滚时自动释放。 */
export async function tryAdvisoryXactLock(
  tx: DatabaseTransaction,
  name: string,
): Promise<boolean> {
  const [status] = await tx
    .select({ acquired: sql<boolean>`acquired` })
    .from(
      sql`pg_try_advisory_xact_lock(hashtextextended(${name}, 0)) as acquired`,
    );
  return status.acquired;
}
