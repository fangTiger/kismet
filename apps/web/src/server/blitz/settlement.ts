import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import {
  blitzRoundTimes,
  type BlitzDeployment,
  type BlitzSnapshot,
} from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import { encodeFunctionData, type Address, type Hex } from 'viem';
import type { Database } from '../db/client';
import { acquireLease, releaseLease } from '../db/locks';
import { blitzSettlementCursor } from '../db/schema';
import type { OperationsSender, ReportAlert } from '../operations/sender';
import { blitzContract, blitzMulticall, type BlitzRpc } from './chain';
import type { BlitzBundle, SnapshotResult } from './snapshots';

const scanLimit = 384n;
const batchSize = 40n;
const leaseMs = 330_000;
const empty = 0;
const pending = 1;
const settled = 2;
const refundable = 3;

function snapshotData(
  bundle: Extract<BlitzBundle, { kind: 'snapshot' }>,
): BlitzSnapshot {
  const [a, b, c] = bundle.prices;
  return {
    t: BigInt(bundle.t),
    evidenceHash: bundle.evidenceHash,
    prices: [BigInt(a), BigInt(b), BigInt(c)],
  };
}

export async function runBlitzSettlement({
  db,
  rpc,
  deployment,
  sender,
  getOrCreateSnapshot,
  report,
  deadline,
  maxTransactions = 20,
}: {
  db: Database;
  rpc: BlitzRpc;
  deployment: BlitzDeployment;
  sender: Pick<
    OperationsSender,
    'send' | 'get' | 'archiveReverted' | 'resumePending'
  >;
  getOrCreateSnapshot: (t: number) => Promise<SnapshotResult>;
  report: ReportAlert;
  deadline: number;
  maxTransactions?: number;
}) {
  if (Date.now() >= deadline) return 'skipped';
  const contract = blitzContract(deployment);
  const { config, chainId } = deployment;
  const verifyingContract = contract.address.toLowerCase() as Address;
  const scope = `blitz:${chainId}:${verifyingContract}`;
  const lease = `blitz-settle:${chainId}:${verifyingContract}`;
  const holder = randomUUID();
  if (!(await acquireLease(db, lease, holder, leaseMs))) return 'skipped';

  async function warn(
    type: string,
    roundId: bigint,
    message: string,
    details = {},
  ) {
    await report({
      type: `blitz-${type}`,
      level: 'warning',
      subject: `${scope}:${roundId}`,
      details: { message, ...details },
    });
  }

  try {
    const { timestamp, number: blockNumber } = await rpc.getBlock();
    const period = BigInt(config.period);
    const elapsed = timestamp - BigInt(config.genesis);
    if (elapsed < BigInt(config.bettingBuffer)) return;
    const startOffset = elapsed - BigInt(config.timeout) - 2n * period;
    const firstRound = startOffset > 0n ? startOffset / period : 0n;
    const cursorKey = { chainId, verifyingContract };
    const cursorColumns = [
      blitzSettlementCursor.chainId,
      blitzSettlementCursor.verifyingContract,
    ];
    await db
      .insert(blitzSettlementCursor)
      .values({ ...cursorKey, nextRound: firstRound })
      .onConflictDoNothing({ target: cursorColumns });
    const [cursor] = await db
      .select()
      .from(blitzSettlementCursor)
      .where(
        and(
          eq(blitzSettlementCursor.chainId, chainId),
          eq(blitzSettlementCursor.verifyingContract, verifyingContract),
        ),
      );
    let nextRound = cursor.nextRound;
    const end = cursor.nextRound + scanLimit;
    let sent = 0;
    const quarantine = new Map<Address, boolean>();
    const attempted = new Set<string>();
    const eligibleThrough =
      (elapsed + BigInt(config.bettingBuffer)) / period - 1n;
    const last = eligibleThrough < end ? eligibleThrough + 1n : end;
    if (nextRound >= last || Date.now() >= deadline) return;
    await sender.resumePending();

    async function isQuarantined(signer: Address) {
      const cached = quarantine.get(signer);
      if (cached !== undefined) return cached;
      const result = await rpc.readContract({
        ...contract,
        functionName: 'quarantinedSigners',
        args: [signer],
        blockNumber,
      });
      quarantine.set(signer, result);
      return result;
    }

    async function submit(roundId: bigint, key: string, data: Hex) {
      if (Date.now() >= deadline || sent >= maxTransactions) return false;
      const previous = await sender.get(key);
      if (previous?.status === 'superseded_external') {
        await warn(
          'transaction-superseded',
          roundId,
          'Blitz 交易 nonce 已被库外交易消耗',
          { key },
        );
        return false;
      }
      if (
        previous?.status === 'pending' ||
        (attempted.has(key) && previous?.status !== 'confirmed')
      )
        return false;
      if (previous?.status === 'reverted') {
        await warn(
          'transaction-reverted',
          roundId,
          '此前 Blitz 交易回退，准备重试',
          { key },
        );
        await sender.archiveReverted(
          key,
          `${key}:reverted:${previous.from.toLowerCase()}:${previous.nonce}`,
        );
      }
      if (Date.now() >= deadline) return false;
      if (previous?.status !== 'confirmed') {
        sent++;
        attempted.add(key);
        const record = await sender.send(key, { to: contract.address, data });
        if (record.status === 'reverted')
          await warn('transaction-reverted', roundId, 'Blitz 交易回退', {
            key,
            txHash:
              record.receipt?.transactionHash ?? record.attempts.at(-1)?.hash,
          });
        if (record.status !== 'confirmed') return false;
      }
      if (Date.now() >= deadline) return false;
      // 成功交易可能只处理了共享边界另一轮，游标以本轮链上状态为准。
      const round = await rpc.readContract({
        ...contract,
        functionName: 'roundInfo',
        args: [roundId],
      });
      return round.status === settled || round.status === refundable;
    }

    batches: for (
      let first = nextRound;
      first < last && Date.now() < deadline;
      first += batchSize
    ) {
      const ids: bigint[] = [];
      for (let id = first; id < last && id < first + batchSize; id++)
        ids.push(id);
      const rounds = await rpc.multicall({
        blockNumber,
        multicallAddress: blitzMulticall,
        allowFailure: false,
        contracts: ids.map((id) => ({
          ...contract,
          functionName: 'roundInfo' as const,
          args: [id] as const,
        })),
      });
      for (const [index, id] of ids.entries()) {
        if (Date.now() >= deadline || sent >= maxTransactions) break batches;
        const { status, total, params } = rounds[index];
        const { lock, close } = blitzRoundTimes(config, id);
        if (
          (status === empty && total === 0n) ||
          status === settled ||
          status === refundable
        ) {
          if (id === nextRound) nextRound++;
          continue;
        }
        if (
          status !== pending ||
          timestamp < close + BigInt(config.settleMinDelay)
        )
          continue;
        try {
          const signer = params.signer.toLowerCase() as Address;
          const quarantined = await isQuarantined(signer);
          const expired = close + BigInt(config.timeout) <= timestamp;
          let terminal: boolean;
          if (quarantined || expired) {
            if (quarantined)
              await warn(
                'signer-quarantined',
                id,
                'Blitz 轮次的签名者已被隔离',
                { signer },
              );
            terminal = await submit(
              id,
              `${scope}:refund:${id}`,
              encodeFunctionData({
                ...contract,
                functionName: 'markRefund',
                args: [id],
              }),
            );
          } else {
            if (Date.now() >= deadline) break batches;
            const start = await getOrCreateSnapshot(Number(lock));
            if (Date.now() >= deadline) break batches;
            const end = await getOrCreateSnapshot(Number(close));
            if (start.status === 'pending' || end.status === 'pending') {
              if (timestamp >= close + 180n)
                await warn(
                  'snapshot-pending',
                  id,
                  'Blitz 轮次价格超过宽限时间仍待定',
                );
              continue;
            }
            const findSignature = (bundle?: BlitzBundle) =>
              bundle?.signatures.find(
                (entry) => entry.signer.toLowerCase() === signer,
              )?.signature;
            const a = start.status === 'ready' ? start.bundle : undefined;
            const b = end.status === 'ready' ? end.bundle : undefined;
            const voidBundle = [a, b].find(
              (bundle) => bundle?.kind === 'void' && findSignature(bundle),
            );
            const voidSignature = findSignature(voidBundle);
            const sigStart = findSignature(a);
            const sigEnd = findSignature(b);
            if (voidBundle && voidSignature) {
              terminal = await submit(
                id,
                `${scope}:void:${voidBundle.t}:${signer}`,
                encodeFunctionData({
                  ...contract,
                  functionName: 'voidSnapshot',
                  args: [
                    {
                      t: BigInt(voidBundle.t),
                      evidenceHash: voidBundle.evidenceHash,
                    },
                    voidSignature,
                  ],
                }),
              );
            } else if (
              a?.kind === 'snapshot' &&
              b?.kind === 'snapshot' &&
              sigStart &&
              sigEnd
            ) {
              terminal = await submit(
                id,
                `${scope}:settle:${id}`,
                encodeFunctionData({
                  ...contract,
                  functionName: 'settle',
                  args: [
                    id,
                    snapshotData(a),
                    snapshotData(b),
                    sigStart,
                    sigEnd,
                  ],
                }),
              );
            } else if (!a || !b) {
              await warn('snapshot-unavailable', id, 'Blitz 轮次签名包不可用');
              continue;
            } else {
              await warn(
                'signer-mismatch',
                id,
                'Blitz 签名包不含轮次固定签名者的签名',
                { signer },
              );
              continue;
            }
          }
          if (terminal && id === nextRound) nextRound++;
        } catch (error) {
          logServerError('blitz', 'settlement-round', error, { level: 'warn' });
          await warn(
            'settlement-error',
            id,
            'Blitz 轮次兜底操作失败，等待重试',
          );
        }
      }
    }
    if (nextRound > cursor.nextRound)
      await db
        .insert(blitzSettlementCursor)
        .values({ ...cursorKey, nextRound })
        .onConflictDoUpdate({
          target: cursorColumns,
          set: {
            nextRound: sql`greatest(${blitzSettlementCursor.nextRound}, ${nextRound})`,
          },
        });
  } finally {
    await releaseLease(db, lease, holder);
  }
}
