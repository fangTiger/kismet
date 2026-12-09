import { and, eq, inArray } from 'drizzle-orm';
import type { CircleIntent } from 'kismet-api';
import { blitzRoundTimes, type BlitzDeployment } from 'kismet-sdk';
import { encodeFunctionData, erc20Abi } from 'viem';
import { ApiError } from '../api/http';
import { blitzContract, type BlitzRpc } from '../blitz/chain';
import type { Database } from '../db/client';
import { blitzPayload, blitzSignature } from '../db/schema';

// 允许一次授权覆盖多轮操作，最多为链上当前单账户单轮限额的 100 倍。
const approvalMultiplier = 100n;
const empty = 0;
const pending = 1;

export interface CircleBlitzChain {
  deployment: BlitzDeployment;
  rpc: Pick<BlitzRpc, 'getBlock' | 'readContract'>;
}

type BlitzIntent = Extract<CircleIntent, { kind: `blitz${string}` }>;

export function isBlitzIntent(intent: CircleIntent): intent is BlitzIntent {
  return intent.kind.startsWith('blitz');
}

function roundTimes(deployment: BlitzDeployment, roundId: bigint) {
  try {
    return blitzRoundTimes(deployment.config, roundId);
  } catch {
    throw new ApiError(400, 'invalid_request', 'Blitz 轮次超出范围');
  }
}

export async function blitzIntentTransaction(
  db: Database,
  intent: BlitzIntent,
  chain: CircleBlitzChain | undefined,
) {
  if (!chain)
    throw new ApiError(503, 'blitz_unavailable', 'Blitz 写入暂不可用');
  const { deployment, rpc } = chain;
  const { config } = deployment;
  const contract = blitzContract(deployment);
  const to = contract.address;

  switch (intent.kind) {
    case 'blitzApprove': {
      const { maxUserBet } = await rpc.readContract({
        ...contract,
        functionName: 'currentParams',
      });
      if (intent.amount > maxUserBet * approvalMultiplier)
        throw new ApiError(400, 'aboveMaximum', 'Blitz 授权金额超过限额');
      return {
        to: config.usdc,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [to, intent.amount],
        }),
      };
    }
    case 'blitzBet': {
      const { roundId, outcome, amount, account } = intent;
      const { open, lock } = roundTimes(deployment, roundId);
      const { number: blockNumber, timestamp } = await rpc.getBlock();
      if (timestamp < open || timestamp >= lock - BigInt(config.bettingBuffer))
        throw new ApiError(
          400,
          'blitz_betting_closed',
          '该 Blitz 轮次当前不可下注',
        );
      const call = { ...contract, blockNumber };
      const [round, position, paused] = await Promise.all([
        rpc.readContract({
          ...call,
          functionName: 'roundInfo',
          args: [roundId],
        }),
        rpc.readContract({
          ...call,
          functionName: 'positionInfo',
          args: [roundId, account],
        }),
        rpc.readContract({ ...call, functionName: 'paused' }),
      ]);
      if (paused || (round.status !== empty && round.status !== pending))
        throw new ApiError(
          400,
          'blitz_betting_closed',
          '该 Blitz 轮次当前不可下注',
        );
      const params =
        round.status === empty
          ? await rpc.readContract({ ...call, functionName: 'currentParams' })
          : round.params;
      const quarantined = await rpc.readContract({
        ...call,
        functionName: 'quarantinedSigners',
        args: [params.signer],
      });
      if (quarantined)
        throw new ApiError(
          400,
          'blitz_betting_closed',
          '该 Blitz 轮次当前不可下注',
        );
      if (amount < params.minBet)
        throw new ApiError(400, 'belowMinimum', 'Blitz 下注金额低于下限');
      if (
        position.stakes.reduce((total, stake) => total + stake, amount) >
        params.maxUserBet
      )
        throw new ApiError(
          400,
          'aboveMaximum',
          'Blitz 累计下注金额超过单轮限额',
        );
      if (round.total + amount > params.maxRoundPool)
        throw new ApiError(
          400,
          'aboveMaximum',
          'Blitz 下注金额超过总奖池剩余额度',
        );
      if (round.stakes[outcome] + amount > params.maxOutcomePool)
        throw new ApiError(
          400,
          'aboveMaximum',
          'Blitz 下注金额超过该结果剩余额度',
        );
      return {
        to,
        data: encodeFunctionData({
          ...contract,
          functionName: 'bet',
          args: [roundId, outcome, amount],
        }),
      };
    }
    case 'blitzClaim':
      return {
        to,
        data: encodeFunctionData({
          ...contract,
          functionName: 'claim',
          args: [intent.roundIds],
        }),
      };
    case 'blitzSettleAndClaim': {
      const { roundId } = intent;
      const { lock, close } = roundTimes(deployment, roundId);
      const unavailable = () =>
        new ApiError(
          409,
          'blitz_snapshot_unavailable',
          '该轮次的 Blitz 签名包不可用',
        );
      if (!Number.isSafeInteger(Number(close))) throw unavailable();
      const round = await rpc.readContract({
        ...contract,
        functionName: 'roundInfo',
        args: [roundId],
      });
      const rows = await db
        .select({
          t: blitzPayload.t,
          prices: blitzPayload.prices,
          evidenceHash: blitzPayload.evidenceHash,
          signature: blitzSignature.signature,
        })
        .from(blitzPayload)
        .innerJoin(
          blitzSignature,
          eq(blitzSignature.payloadId, blitzPayload.id),
        )
        .where(
          and(
            eq(blitzPayload.chainId, deployment.chainId),
            eq(blitzPayload.verifyingContract, to.toLowerCase() as typeof to),
            eq(blitzPayload.kind, 'snapshot'),
            eq(
              blitzSignature.signer,
              round.params.signer.toLowerCase() as typeof to,
            ),
            inArray(blitzPayload.t, [Number(lock), Number(close)]),
          ),
        );
      const snapshot = (t: bigint) => {
        const row = rows.find((item) => item.t === Number(t));
        if (!row?.prices) throw unavailable();
        const [a, b, c] = row.prices;
        return {
          data: {
            t,
            prices: [BigInt(a), BigInt(b), BigInt(c)] as const,
            evidenceHash: row.evidenceHash,
          },
          signature: row.signature,
        };
      };
      const start = snapshot(lock);
      const end = snapshot(close);
      return {
        to,
        data: encodeFunctionData({
          ...contract,
          functionName: 'settleAndClaim',
          args: [roundId, start.data, end.data, start.signature, end.signature],
        }),
      };
    }
  }
}
