import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Database } from '../db/client';
import { acquireLease, releaseLease } from '../db/locks';
import { scheduleStatus } from '../db/schema';
import { createArcIndexer } from '../indexer/indexer';
import {
  DEFAULT_SCHEDULER_BUDGET_MS,
  processReceiptQueue,
} from '../indexer/receipts';
import { runMonitoring } from '../monitoring/monitor';
import { createPointsEngine } from '../points/engine';
import { createArcOperations } from './runtime';
import { readScheduleStatus } from './schedule-status';

const LEASE_MS = 330_000;
const INDEX_LEASE_POLL_MS = 1_000;

function indexLeaseWaitMs() {
  const wait = Number(process.env.SCHEDULE_INDEX_LEASE_WAIT_MS ?? 15_000);
  if (!Number.isSafeInteger(wait) || wait < 10_000 || wait > 20_000)
    throw new RangeError('索引租约等待时间须为 10000 至 20000 毫秒');
  return wait;
}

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
    let skippedIndex = false;
    let indexer: ReturnType<typeof createArcIndexer> | undefined;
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
      indexer = createArcIndexer(db);
      const indexDeadline = Math.min(
        deadline,
        Date.now() + DEFAULT_SCHEDULER_BUDGET_MS,
      );
      const waitUntil = Math.min(
        indexDeadline,
        Date.now() + indexLeaseWaitMs(),
      );
      if (Date.now() >= indexDeadline) throw new Error('索引阶段已无执行时间');
      for (;;) {
        const indexed = await processReceiptQueue(
          { db, indexer },
          { deadline: indexDeadline },
        );
        if (indexed !== undefined) return;
        const remaining = waitUntil - Date.now();
        if (remaining <= 0) {
          skippedIndex = true;
          return;
        }
        await delay(Math.min(INDEX_LEASE_POLL_MS, remaining));
      }
    });
    if (ops.wallet) {
      await run('open-markets', ops.runOpenMarkets);
      await run('settle-timeouts', ops.runTimeoutSettlements);
      await run('resolution-audits', ops.reconcileResolutionAudits);
    }
    await run('monitoring', async () => {
      await runMonitoring({
        db,
        rpc: ops.rpc,
        deployment: ops.deployment,
        wallet: ops.wallet,
        report: ops.report,
        lastSuccessfulScheduleAt: previous.lastSuccessfulScheduleAt
          ? new Date(previous.lastSuccessfulScheduleAt)
          : null,
      });
      await (indexer ?? createArcIndexer(db)).reconcileOutstandingCollateral({
        deadline,
        report: ops.report,
      });
    });
    await run('points-settlement', () =>
      createPointsEngine({
        db,
        deployment: ops.deployment,
        wallet: ops.wallet,
        report: ops.report,
      }).settlePendingWeeks({ deadline }),
    );
    const skipDetails = skippedIndex
      ? { skipped: [{ step: 'index', reason: 'lease-occupied' }] as const }
      : {};
    if (failed.length)
      return { status: 'failed', failed, ...skipDetails } as const;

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
      ...skipDetails,
    } as const;
  } finally {
    await releaseLease(db, name, holder);
  }
}
