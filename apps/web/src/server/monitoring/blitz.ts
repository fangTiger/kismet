import { and, eq, inArray, sql } from 'drizzle-orm';
import type { BlitzDeployment } from 'kismet-sdk';
import { logServerError, retryRpcCall } from 'kismet-sdk/server';
import { erc20Abi, type Address } from 'viem';
import { blitzContract, type BlitzRpc } from '../blitz/chain';
import type { Database } from '../db/client';
import { blitzEvents, blitzIndexCursor, blitzRounds } from '../db/schema';
import { createAlertSink, type AlertSink } from './alerts';

const views = [
  'unsettledDeposits',
  'outstanding',
  'feesAccrued',
  'protocolFeesWithdrawable',
  'integratorFeesWithdrawable',
] as const;
type Accounting = Record<(typeof views)[number], bigint>;

async function readAccounting(db: Database, deployment: BlitzDeployment) {
  const { chainId } = deployment;
  const address = deployment.addresses.blitz.toLowerCase() as Address;
  return db.transaction(
    async (tx) => {
      const [cursor] = await tx
        .select()
        .from(blitzIndexCursor)
        .where(
          and(
            eq(blitzIndexCursor.chainId, chainId),
            eq(blitzIndexCursor.verifyingContract, address),
          ),
        );
      if (!cursor) return undefined;
      const [[round], [fees]] = await Promise.all([
        tx
          .select({
            unsettled: sql<string>`coalesce(sum(${blitzRounds.total}) filter (where ${blitzRounds.status} = 'pending'), 0)`,
            outstanding: sql<string>`coalesce(sum(case when ${blitzRounds.status} = 'pending' then ${blitzRounds.total}
          else ${blitzRounds.payoutPool} - ${blitzRounds.paid} - ${blitzRounds.dust} end), 0)`,
            accrued: sql<string>`coalesce(sum(${blitzRounds.fee} + ${blitzRounds.dust}), 0)`,
          })
          .from(blitzRounds)
          .where(
            and(
              eq(blitzRounds.chainId, chainId),
              eq(blitzRounds.verifyingContract, address),
            ),
          ),
        tx
          .select({
            protocolReleased: sql<string>`coalesce(sum((${blitzEvents.args}->>'protocol')::numeric), 0)`,
            integratorReleased: sql<string>`coalesce(sum((${blitzEvents.args}->>'integrator')::numeric), 0)`,
            protocolWithdrawn: sql<string>`coalesce(sum((${blitzEvents.args}->>'protocolAmount')::numeric), 0)`,
            integratorWithdrawn: sql<string>`coalesce(sum((${blitzEvents.args}->>'integratorAmount')::numeric), 0)`,
          })
          .from(blitzEvents)
          .where(
            and(
              eq(blitzEvents.chainId, chainId),
              eq(blitzEvents.verifyingContract, address),
              inArray(blitzEvents.eventName, ['FeesReleased', 'FeesWithdrawn']),
            ),
          ),
      ]);
      const protocolWithdrawn = BigInt(fees.protocolWithdrawn);
      const integratorWithdrawn = BigInt(fees.integratorWithdrawn);
      const indexed: Accounting = {
        unsettledDeposits: BigInt(round.unsettled),
        outstanding: BigInt(round.outstanding),
        feesAccrued:
          BigInt(round.accrued) - protocolWithdrawn - integratorWithdrawn,
        protocolFeesWithdrawable:
          BigInt(fees.protocolReleased) - protocolWithdrawn,
        integratorFeesWithdrawable:
          BigInt(fees.integratorReleased) - integratorWithdrawn,
      };
      return {
        blockNumber: cursor.blockNumber,
        blockHash: cursor.blockHash,
        indexed,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

const strings = (record: Accounting) =>
  Object.fromEntries(views.map((view) => [view, record[view].toString()]));

export async function reconcileBlitz({
  db,
  rpc,
  deployment,
  deadline = Date.now() + 30_000,
  report = createAlertSink(db),
}: {
  db: Database;
  rpc: Pick<BlitzRpc, 'getBlock' | 'readContract'>;
  deployment: BlitzDeployment;
  deadline?: number;
  report?: AlertSink;
}) {
  const contract = blitzContract(deployment);
  const subject = `${deployment.chainId}:${contract.address.toLowerCase()}`;
  const warn: AlertSink = async (entry) => {
    try {
      await report(entry);
    } catch (error) {
      logServerError('blitz', 'report-reconciliation', error, {
        level: 'warn',
      });
    }
  };
  let block: string | undefined;
  try {
    if (Date.now() >= deadline) return;
    const snapshot = await readAccounting(db, deployment);
    if (!snapshot) return;
    const { blockNumber, blockHash, indexed } = snapshot;
    block = blockNumber.toString();
    const read = <T>(call: () => Promise<T>) =>
      retryRpcCall(call, { deadline });
    const verifyBlock = async () => {
      if ((await read(() => rpc.getBlock({ blockNumber }))).hash !== blockHash)
        throw new Error('Blitz 对账区块与索引检查点不一致');
    };
    await verifyBlock();
    const [
      unsettledDeposits,
      outstanding,
      feesAccrued,
      protocolFeesWithdrawable,
      integratorFeesWithdrawable,
      balance,
    ] = await Promise.all([
      ...views.map((functionName) =>
        read(() =>
          rpc.readContract({ ...contract, functionName, blockNumber }),
        ),
      ),
      read(() =>
        rpc.readContract({
          address: deployment.config.usdc,
          abi: erc20Abi,
          args: [contract.address],
          functionName: 'balanceOf',
          blockNumber,
        }),
      ),
    ]);
    await verifyBlock();
    const onchain = {
      unsettledDeposits,
      outstanding,
      feesAccrued,
      protocolFeesWithdrawable,
      integratorFeesWithdrawable,
    };
    const differences = Object.fromEntries(
      views.map((view) => [view, onchain[view] - indexed[view]]),
    ) as Accounting;
    const balanceSurplus = balance - onchain.outstanding - onchain.feesAccrued;
    const matches =
      balanceSurplus >= 0n && views.every((view) => differences[view] === 0n);
    if (!matches)
      await warn({
        level: balanceSurplus < 0n ? 'critical' : 'warning',
        type: 'blitz-reconciliation-mismatch',
        subject,
        details: {
          message: 'Blitz 索引与链上账目不一致或余额不足',
          blockNumber: block,
          indexed: strings(indexed),
          onchain: strings(onchain),
          differences: strings(differences),
          balance: balance.toString(),
          balanceSurplus: balanceSurplus.toString(),
        },
      });
    return {
      blockNumber,
      balance,
      indexed,
      onchain,
      differences,
      balanceSurplus,
      matches,
    };
  } catch (error) {
    logServerError('blitz', 'reconciliation', error, { level: 'warn' });
    await warn({
      level: 'warning',
      type: 'blitz-reconciliation-unknown',
      subject,
      details: { message: 'Blitz 对账状态未知', blockNumber: block ?? null },
    });
  }
}
