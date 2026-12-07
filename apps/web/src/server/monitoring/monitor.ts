import { and, eq, gt, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { ftMarketV2Abi } from 'kismet-sdk';
import { erc20Abi, type Address } from 'viem';
import type { Database } from '../db/client';
import {
  indexCursor,
  markets,
  pendingTx,
  questions,
  transactionAttempts,
} from '../db/schema';
import { createAlertSink, type AlertSink } from './alerts';
import { readSnapshot, type MonitorRpc } from './chain';
import { checkGovernanceState, checkIndexedChanges } from './governance';

const HEARTBEAT_LIMIT_MS = 45 * 60_000;
type IndexCursor = typeof indexCursor.$inferSelect;

export interface MonitorDeployment {
  chainId: number;
  blockNumber: number;
  addresses: Record<
    | 'controller'
    | 'router'
    | 'adaptor'
    | 'badge'
    | 'controllerProxyAdmin'
    | 'routerProxyAdmin',
    Address
  >;
  config: {
    deployer: Address;
    highPriv: Address;
    hotWallet: Address;
    collateral: Address;
    badgeSigner: Address;
    integrator: Address;
    minBuy: number;
    maxBuy: number;
    maxPerMarket: number;
    integratorFeeBps: number;
  };
}

export async function checkSolvency({
  db,
  chainId,
  blockNumber,
  rpc,
  report,
}: {
  db: Database;
  chainId: number;
  blockNumber?: bigint;
  rpc: Pick<MonitorRpc, 'multicall'>;
  report: AlertSink;
}) {
  // 活跃市场全部检查。终裁或超时市场在索引确认奖池结清后退出。
  const monitored = await db
    .select({ market: markets.market, collateral: markets.collateral })
    .from(markets)
    .leftJoin(
      questions,
      and(
        eq(questions.chainId, markets.chainId),
        eq(questions.questionId, markets.questionId),
      ),
    )
    .where(
      and(
        eq(markets.chainId, chainId),
        or(
          isNull(questions.status),
          inArray(questions.status, ['unresolved', 'resolved']),
          gt(markets.totalMarketCap, 0n),
        ),
      ),
    );
  if (!monitored.length) return;

  const calls = monitored.flatMap(({ market, collateral }) => [
    {
      address: collateral,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [market],
    },
    { address: market, abi: ftMarketV2Abi, functionName: 'totalMarketCap' },
  ]);
  const readings =
    blockNumber === undefined
      ? []
      : await readSnapshot(rpc, blockNumber, calls);
  for (const [index, { market }] of monitored.entries()) {
    const balance = readings[index * 2];
    const pool = readings[index * 2 + 1];
    const block = blockNumber?.toString() ?? null;
    if (
      balance?.status !== 'success' ||
      pool?.status !== 'success' ||
      typeof balance.result !== 'bigint' ||
      typeof pool.result !== 'bigint'
    ) {
      await report({
        level: 'warning',
        type: 'solvency-unknown',
        subject: market,
        details: {
          message: '偿付状态未知，无法读取同一区块的余额与奖池',
          blockNumber: block,
        },
      });
    } else if (balance.result < pool.result) {
      await report({
        level: 'critical',
        type: 'solvency-shortfall',
        subject: market,
        details: {
          blockNumber: block,
          balance: balance.result.toString(),
          totalMarketCap: pool.result.toString(),
          recommendation: '请 GUARDIAN 暂停 Controller 并核查市场 USDC 缺口',
        },
      });
    }
  }
}

function positiveMilliseconds(
  value: string | undefined,
  fallback: number,
): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0)
    throw new RangeError('监控告警阈值必须为正整数毫秒');
  return parsed;
}

function walletMinimum(value = process.env.MONITOR_MIN_WALLET_USDC): bigint {
  if (value === undefined) return 100_000_000n;
  if (!/^\d+$/.test(value))
    throw new RangeError('热钱包余额阈值须为 USDC 最小单位整数');
  return BigInt(value);
}

async function checkOperatingHealth({
  db,
  deployment,
  now,
  cursor,
  lastSuccessfulScheduleAt,
  report,
}: {
  db: Database;
  deployment: MonitorDeployment;
  now: Date;
  cursor?: IndexCursor;
  lastSuccessfulScheduleAt: Date | null;
  report: AlertSink;
}) {
  const currentMs = now.getTime();
  const subject = deployment.addresses.controller.toLowerCase();
  if (
    !lastSuccessfulScheduleAt ||
    currentMs - lastSuccessfulScheduleAt.getTime() > HEARTBEAT_LIMIT_MS
  ) {
    await report({
      level: 'warning',
      type: 'schedule-heartbeat-missing',
      subject,
      details: {
        message: '调度成功时间缺失或距今超过 45 分钟',
        lastSuccessfulScheduleAt:
          lastSuccessfulScheduleAt?.toISOString() ?? null,
      },
    });
  }

  const indexDelayMs = positiveMilliseconds(
    process.env.MONITOR_INDEX_DELAY_MS,
    30 * 60_000,
  );
  const indexDelay =
    cursor?.blockTimestamp == null
      ? undefined
      : currentMs - Number(cursor.blockTimestamp) * 1_000;
  if (
    !cursor?.lastSuccessAt ||
    currentMs - cursor.lastSuccessAt.getTime() > indexDelayMs ||
    (cursor.headBlock > cursor.blockNumber &&
      indexDelay !== undefined &&
      indexDelay > indexDelayMs)
  ) {
    await report({
      level: 'warning',
      type: 'indexer-delay',
      subject,
      details: {
        message: '索引同步延迟超过阈值或尚无成功记录',
        indexedBlock: cursor?.blockNumber.toString() ?? null,
        headBlock: cursor?.headBlock.toString() ?? null,
        lastSuccessAt: cursor?.lastSuccessAt?.toISOString() ?? null,
        thresholdMs: indexDelayMs,
      },
    });
  }

  const pendingTimeout = positiveMilliseconds(
    process.env.MONITOR_PENDING_TIMEOUT_MS,
    15 * 60_000,
  );
  const overdue = await db
    .select({
      businessKey: pendingTx.businessKey,
      nonce: pendingTx.nonce,
      from: pendingTx.from,
      signedAt: transactionAttempts.signedAt,
    })
    .from(pendingTx)
    .innerJoin(
      transactionAttempts,
      and(
        eq(transactionAttempts.businessKey, pendingTx.businessKey),
        eq(transactionAttempts.position, 0),
      ),
    )
    .where(
      and(
        eq(pendingTx.chainId, deployment.chainId),
        eq(pendingTx.status, 'pending'),
        lte(transactionAttempts.signedAt, BigInt(currentMs - pendingTimeout)),
      ),
    );
  for (const tx of overdue) {
    await report({
      level: 'warning',
      type: 'pending-transaction-timeout',
      subject: tx.businessKey,
      details: {
        from: tx.from,
        nonce: tx.nonce.toString(),
        firstSignedAt: new Date(Number(tx.signedAt)).toISOString(),
        thresholdMs: pendingTimeout,
      },
    });
  }
}

export { type MonitorRpc } from './chain';

export async function runMonitoring({
  db,
  rpc,
  deployment,
  wallet = deployment.config.hotWallet,
  lastSuccessfulScheduleAt,
  now = new Date(),
  report = createAlertSink(db, { now: () => now }),
}: {
  db: Database;
  rpc: MonitorRpc;
  deployment: MonitorDeployment;
  wallet?: Address;
  lastSuccessfulScheduleAt: Date | null;
  now?: Date;
  report?: AlertSink;
}): Promise<void> {
  const [cursor] = await db
    .select()
    .from(indexCursor)
    .where(
      and(
        eq(indexCursor.chainId, deployment.chainId),
        sql`lower(${indexCursor.controller}) = ${deployment.addresses.controller.toLowerCase()}`,
      ),
    );
  const blockNumber = await rpc
    .getBlockNumber({ cacheTime: 0 })
    .catch(() => undefined);

  await checkIndexedChanges({
    db,
    deployment,
    wallet,
    cursorBlock: cursor?.blockNumber,
    report,
  });
  await checkSolvency({
    db,
    chainId: deployment.chainId,
    blockNumber,
    rpc,
    report,
  });
  await checkGovernanceState({
    deployment,
    wallet,
    rpc,
    blockNumber,
    minimumWalletBalance: walletMinimum(),
    report,
  });
  await checkOperatingHealth({
    db,
    deployment,
    now,
    cursor,
    lastSuccessfulScheduleAt,
    report,
  });
}
