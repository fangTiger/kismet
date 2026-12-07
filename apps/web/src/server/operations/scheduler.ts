import { randomUUID } from 'node:crypto';
import type { Database } from '../db/client';
import { acquireLease, releaseLease } from '../db/locks';
import { scheduleStatus } from '../db/schema';
import { createArcIndexer } from '../indexer/indexer';
import { processReceiptQueue } from '../indexer/receipts';
import { runMonitoring } from '../monitoring/monitor';
import { createPointsEngine } from '../points/engine';
import { createArcOperations } from './runtime';
import { readScheduleStatus } from './schedule-status';

const LEASE_MS = 330_000;

export async function runSchedule(db: Database) {
  const deadline = Date.now() + 270_000;
  const ops = createArcOperations(db);
  const { chainId, addresses } = ops.deployment;
  const name = `offchain-schedule:${chainId}:${addresses.controller.toLowerCase()}`;
  const holder = randomUUID();
  if (!(await acquireLease(db, name, holder, LEASE_MS)))
    return { status: 'busy' } as const;

  try {
    const previous = await readScheduleStatus(db, chainId);
    const failed: string[] = [];
    const run = async (step: string, task: () => Promise<unknown>) => {
      try {
        await task();
      } catch {
        failed.push(step);
        await ops.report({
          level: 'warning',
          type: 'schedule-step-failed',
          subject: step,
          details: { message: '调度阶段未完成' },
        });
      }
    };
    await run('index', async () => {
      const indexer = createArcIndexer(db);
      if ((await processReceiptQueue({ db, indexer })) === undefined)
        throw new Error('当前索引租约已被占用');
    });
    if (ops.wallet) {
      await run('open-markets', ops.runOpenMarkets);
      await run('settle-timeouts', ops.runTimeoutSettlements);
      await run('resolution-audits', ops.reconcileResolutionAudits);
    }
    await run('monitoring', () =>
      runMonitoring({
        db,
        rpc: ops.rpc,
        deployment: ops.deployment,
        wallet: ops.wallet,
        report: ops.report,
        lastSuccessfulScheduleAt: previous.lastSuccessfulScheduleAt
          ? new Date(previous.lastSuccessfulScheduleAt)
          : null,
      }),
    );
    await run('points-settlement', () =>
      createPointsEngine({
        db,
        deployment: ops.deployment,
        wallet: ops.wallet,
        report: ops.report,
      }).settlePendingWeeks({ deadline }),
    );
    if (failed.length) return { status: 'failed', failed } as const;

    const lastSuccessAt = new Date();
    await db
      .insert(scheduleStatus)
      .values({ chainId, lastSuccessAt })
      .onConflictDoUpdate({
        target: scheduleStatus.chainId,
        set: { lastSuccessAt },
      });
    return {
      status: 'success',
      lastSuccessfulScheduleAt: lastSuccessAt.toISOString(),
    } as const;
  } finally {
    await releaseLease(db, name, holder);
  }
}
