import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { getBlitzDeploymentFromEnv, type BlitzDeployment } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { recentBlitzArchive } from '../blitz/archive';
import { createSignerAuthorization } from '../blitz/chain';
import { runBlitzSettlement } from '../blitz/settlement';
import { createSnapshotService, readBlitzSigner } from '../blitz/snapshots';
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
  const startedAt = Date.now();
  const deadline = startedAt + 270_000;
  const ops = createArcOperations(db, deadline);
  const { chainId, addresses } = ops.deployment;
  const name = `offchain-schedule:${chainId}:${addresses.controller.toLowerCase()}`;
  const holder = randomUUID();
  if (!(await acquireLease(db, name, holder, LEASE_MS)))
    return { status: 'busy' } as const;

  try {
    const previous = await readScheduleStatus(db, chainId);
    const failed: string[] = [];
    let skippedIndex = false;
    let indexedBlocks = 0n;
    const steps: Record<
      string,
      {
        status: 'success' | 'failed' | 'skipped';
        durationMs: number;
      }
    > = {};
    let indexer: ReturnType<typeof createArcIndexer> | undefined;
    const run = async (step: string, task: () => Promise<unknown>) => {
      const startedAt = Date.now();
      try {
        const outcome = await task();
        steps[step] = {
          status:
            outcome === 'skipped' || (step === 'index' && skippedIndex)
              ? 'skipped'
              : 'success',
          durationMs: Date.now() - startedAt,
        };
      } catch (error) {
        steps[step] = { status: 'failed', durationMs: Date.now() - startedAt };
        failed.push(step);
        logServerError('schedule', step, error, { responseStatus: 503 });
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
          {
            deadline: indexDeadline,
            onProgress: (blocks) => {
              indexedBlocks = blocks;
            },
          },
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
    for (const [step, task] of [
      ['open-markets', ops.runOpenMarkets],
      ['settle-timeouts', ops.runTimeoutSettlements],
      ['resolution-audits', ops.reconcileResolutionAudits],
    ] as const) {
      if (ops.wallet) await run(step, task);
      else steps[step] = { status: 'skipped', durationMs: 0 };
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
    let blitz: BlitzDeployment | undefined;
    await run('blitz-archive', async () => {
      blitz = getBlitzDeploymentFromEnv();
      if (!blitz || Date.now() >= deadline) return 'skipped';
      await recentBlitzArchive(db, { deadline });
    });
    await run('blitz-settle', async () => {
      if (
        !blitz ||
        !ops.wallet ||
        !ops.operationsSender ||
        Date.now() >= deadline
      )
        return 'skipped';
      let account: ReturnType<typeof readBlitzSigner>;
      try {
        account = readBlitzSigner();
      } catch (error) {
        logServerError('blitz', 'configure-signer', error);
        await ops.report({
          level: 'warning',
          type: 'blitz-signer-config',
          subject: blitz.addresses.blitz,
          details: { message: 'Blitz 签名密钥配置无效' },
        });
        return 'skipped';
      }
      if (!account) return 'skipped';
      const { getOrCreateSnapshot } = createSnapshotService({
        db,
        deployment: blitz,
        account,
        deadline,
        report: ops.report,
        authorize: createSignerAuthorization(ops.rpc, blitz),
      });
      return runBlitzSettlement({
        db,
        deployment: blitz,
        rpc: ops.rpc,
        sender: ops.operationsSender,
        report: ops.report,
        deadline,
        getOrCreateSnapshot,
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
    console.info(
      JSON.stringify({
        scope: 'schedule',
        operation: 'summary',
        durationMs: Date.now() - startedAt,
        indexedBlocks: indexedBlocks.toString(),
        steps,
      }),
    );
    return {
      status: 'success',
      lastSuccessfulScheduleAt: lastSuccessAt.toISOString(),
      ...skipDetails,
    } as const;
  } finally {
    await releaseLease(db, name, holder);
  }
}
