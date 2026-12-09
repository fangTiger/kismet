import { and, eq, sql } from 'drizzle-orm';
import {
  blitzRoundTimes,
  kismetBlitzAbi,
  type BlitzDeployment,
} from 'kismet-sdk';
import { decodeEventLog, type Address, type Hex } from 'viem';
import type { DatabaseTransaction } from '../db/client';
import { blitzEvents, blitzPositions, blitzRounds } from '../db/schema';

export type BlitzEvent = typeof blitzEvents.$inferSelect;

export function decodeBlitzEvent(data: Hex, topics: readonly Hex[]) {
  return decodeEventLog({
    abi: kismetBlitzAbi,
    data,
    topics: [...topics] as [Hex, ...Hex[]],
  });
}

function stakesFor(outcome: number, amount: bigint) {
  return {
    stake0: outcome === 0 ? amount : 0n,
    stake1: outcome === 1 ? amount : 0n,
    stake2: outcome === 2 ? amount : 0n,
  };
}

function priceStrings([a, b, c]: readonly [bigint, bigint, bigint]): [
  string,
  string,
  string,
] {
  return [a.toString(), b.toString(), c.toString()];
}

export async function applyBlitzEvent(
  tx: DatabaseTransaction,
  config: BlitzDeployment['config'],
  event: BlitzEvent,
) {
  const { eventName, args } = decodeBlitzEvent(event.data, event.topics);
  const { chainId, verifyingContract, blockTimestamp } = event;
  if (!args || !('roundId' in args)) return;
  const { roundId } = args;
  const round = { chainId, verifyingContract, roundId };
  const roundWhere = and(
    eq(blitzRounds.chainId, chainId),
    eq(blitzRounds.verifyingContract, verifyingContract),
    eq(blitzRounds.roundId, roundId),
  );

  switch (eventName) {
    case 'BetPlaced': {
      const user = args.user.toLowerCase() as Address;
      const stakes = stakesFor(args.outcome, args.amount);
      await tx
        .insert(blitzRounds)
        .values({
          ...round,
          ...stakes,
          total: args.amount,
          close: blitzRoundTimes(config, roundId).close,
        })
        .onConflictDoUpdate({
          target: [
            blitzRounds.chainId,
            blitzRounds.verifyingContract,
            blitzRounds.roundId,
          ],
          set: {
            stake0: sql`${blitzRounds.stake0} + ${stakes.stake0}`,
            stake1: sql`${blitzRounds.stake1} + ${stakes.stake1}`,
            stake2: sql`${blitzRounds.stake2} + ${stakes.stake2}`,
            total: sql`${blitzRounds.total} + ${args.amount}`,
          },
        });
      await tx
        .insert(blitzPositions)
        .values({ ...round, ...stakes, user })
        .onConflictDoUpdate({
          target: [
            blitzPositions.chainId,
            blitzPositions.verifyingContract,
            blitzPositions.roundId,
            blitzPositions.user,
          ],
          set: {
            stake0: sql`${blitzPositions.stake0} + ${stakes.stake0}`,
            stake1: sql`${blitzPositions.stake1} + ${stakes.stake1}`,
            stake2: sql`${blitzPositions.stake2} + ${stakes.stake2}`,
          },
        });
      break;
    }
    case 'RoundSettled': {
      const [updated] = await tx
        .update(blitzRounds)
        .set({
          status: 'settled',
          settledAt: blockTimestamp,
          winnerMask: args.winnerMask,
          fee: args.fee,
          payoutPool: args.total - args.fee,
          startPrices: priceStrings(args.startPrices),
          endPrices: priceStrings(args.endPrices),
          evidenceHashStart: args.evidenceHashStart,
          evidenceHashEnd: args.evidenceHashEnd,
        })
        .where(
          and(
            roundWhere,
            eq(blitzRounds.total, args.total),
            eq(blitzRounds.status, 'pending'),
          ),
        )
        .returning({ roundId: blitzRounds.roundId });
      if (!updated) throw new Error('Blitz 结算事件与下注投影不一致');
      break;
    }
    case 'RoundVoided': {
      // 保留已作废的价格证据与结算时间，负债恢复为全额退款。
      const [updated] = await tx
        .update(blitzRounds)
        .set({
          status: 'refundable',
          voidedAt: blockTimestamp,
          voidReason: args.reason,
          voidEvidenceHash: args.evidenceHash,
          winnerMask: 0,
          fee: 0n,
          payoutPool: sql`${blitzRounds.total}`,
        })
        .where(and(roundWhere, eq(blitzRounds.claimStarted, false)))
        .returning({ roundId: blitzRounds.roundId });
      if (!updated) throw new Error('Blitz 作废事件与轮次投影不一致');
      break;
    }
    case 'Claimed': {
      const user = args.user.toLowerCase() as Address;
      const [position] = await tx
        .update(blitzPositions)
        .set({
          claimed: true,
          claimedAmount: args.amount,
          isRefund: args.isRefund,
        })
        .where(
          and(
            eq(blitzPositions.chainId, chainId),
            eq(blitzPositions.verifyingContract, verifyingContract),
            eq(blitzPositions.roundId, roundId),
            eq(blitzPositions.user, user),
            eq(blitzPositions.claimed, false),
          ),
        )
        .returning({ user: blitzPositions.user });
      if (!position) throw new Error('Blitz 领取事件与持仓投影不一致');
      await tx
        .update(blitzRounds)
        .set({
          claimStarted: true,
          paid: sql`${blitzRounds.paid} + ${args.amount}`,
        })
        .where(roundWhere);
      break;
    }
    case 'FeesReleased':
      if (args.isDust)
        await tx
          .update(blitzRounds)
          .set({ dust: args.protocol + args.integrator })
          .where(roundWhere);
      break;
  }
}
