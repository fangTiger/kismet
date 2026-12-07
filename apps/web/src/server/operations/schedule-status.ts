import { eq } from 'drizzle-orm';
import type { Database } from '../db/client';
import { indexCursor, scheduleStatus } from '../db/schema';

export async function readScheduleStatus(db: Database, chainId: number) {
  const [schedule, index] = await Promise.all([
    db.select().from(scheduleStatus).where(eq(scheduleStatus.chainId, chainId)),
    db.select().from(indexCursor).where(eq(indexCursor.chainId, chainId)),
  ]);
  return {
    lastSuccessfulScheduleAt: schedule[0]?.lastSuccessAt.toISOString() ?? null,
    lastSuccessfulIndexAt: index[0]?.lastSuccessAt?.toISOString() ?? null,
    indexedBlock: index[0]?.blockNumber.toString() ?? null,
    headBlock: index[0]?.headBlock.toString() ?? null,
  };
}
