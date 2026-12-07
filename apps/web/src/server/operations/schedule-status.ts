import { eq } from 'drizzle-orm';
import type { Address } from 'viem';
import type { Database } from '../db/client';
import { indexCursor, scheduleStatus } from '../db/schema';

export async function readScheduleStatus(
  db: Database,
  chainId: number,
  controller?: Address,
) {
  const [schedule, index] = await Promise.all([
    db.select().from(scheduleStatus).where(eq(scheduleStatus.chainId, chainId)),
    db.select().from(indexCursor).where(eq(indexCursor.chainId, chainId)),
  ]);
  const cursor = index[0];
  const wrongDeployment =
    controller &&
    cursor &&
    cursor.controller.toLowerCase() !== controller.toLowerCase();
  const selected = wrongDeployment ? undefined : cursor;
  return {
    lastSuccessfulScheduleAt: wrongDeployment
      ? null
      : (schedule[0]?.lastSuccessAt.toISOString() ?? null),
    lastSuccessfulIndexAt: selected?.lastSuccessAt?.toISOString() ?? null,
    indexedBlock: selected?.blockNumber.toString() ?? null,
    headBlock: selected?.headBlock.toString() ?? null,
    indexedBlockTimestamp: selected?.blockTimestamp?.toString() ?? null,
  };
}
