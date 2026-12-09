import { and, eq } from 'drizzle-orm';
import { arcTransactionFees, type Deployment } from 'kismet-sdk';
import { formatGwei, type Address, type Hex } from 'viem';
import type { CircleIntent } from 'kismet-api';
import { encodeTradeAction } from '../../lib/trade/calldata';
import { tradeLimitIssue } from '../../lib/trade/quote';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import { markets, outcomes } from '../db/schema';
import {
  blitzIntentTransaction,
  isBlitzIntent,
  type CircleBlitzChain,
} from './blitz-intents';

type IndexedMarket = typeof markets.$inferSelect;
export type FeeStrategy = 'explicit' | 'level';
export interface CircleChain {
  deployment: Deployment;
  feeStrategy: FeeStrategy;
  blitz?: () => CircleBlitzChain | undefined;
  readLimits: (
    account: Address,
    market: Address,
  ) => Promise<{
    minBuy: bigint;
    maxBuy: bigint;
    maxPerMarket: bigint;
    cumulative: bigint;
  }>;
  quoteBuy: (
    market: IndexedMarket,
    tokenId: bigint,
    amount: bigint,
  ) => Promise<bigint>;
  outcomeBalance: (
    market: Address,
    account: Address,
    tokenId: bigint,
  ) => Promise<bigint>;
  estimate: (
    from: Address,
    tx: { to: Address; data: Hex },
  ) => Promise<{ gas: bigint; baseFee: bigint }>;
}

export function circleFees(
  strategy: FeeStrategy,
  gas: bigint,
  baseFee: bigint,
) {
  if (strategy === 'level') return { feeLevel: 'MEDIUM' };
  const fees = arcTransactionFees(baseFee);
  return {
    gasLimit: ((gas * 12n + 9n) / 10n).toString(),
    priorityFee: formatGwei(fees.maxPriorityFeePerGas),
    maxFee: formatGwei(fees.maxFeePerGas),
  };
}

export async function contractPayload(
  db: Database,
  intent: CircleIntent,
  walletId: string,
  options: CircleChain,
) {
  const {
    deployment,
    feeStrategy,
    estimate,
    readLimits,
    quoteBuy,
    outcomeBalance,
  } = options;
  const router = deployment.addresses.router.toLowerCase() as Address;
  const collateral = deployment.config.collateral.toLowerCase() as Address;
  const { key, account } = intent;
  const tx = isBlitzIntent(intent)
    ? await blitzIntentTransaction(db, intent, options.blitz?.())
    : intent.kind === 'claimBadge'
      ? encodeTradeAction({
          kind: intent.kind,
          request: {
            ...intent,
            badge: deployment.addresses.badge.toLowerCase() as Address,
          },
        })
      : await (async () => {
          const { market } = intent;
          const [indexed] = await db
            .select()
            .from(markets)
            .where(
              and(
                eq(markets.chainId, deployment.chainId),
                eq(markets.market, market),
                eq(markets.collateral, collateral),
                eq(markets.parentTokenId, 0n),
              ),
            );
          if (!indexed)
            throw new ApiError(
              404,
              'unsupportedMarket',
              '该市场未被 Kismet 索引',
            );
          if (intent.kind === 'claim')
            return encodeTradeAction({
              kind: 'claim',
              request: { key, account, router, market },
            });
          const { tokenId, amount } = intent;
          const [outcome] = await db
            .select({ tokenId: outcomes.tokenId })
            .from(outcomes)
            .where(
              and(
                eq(outcomes.chainId, deployment.chainId),
                eq(outcomes.questionId, indexed.questionId),
                eq(outcomes.tokenId, tokenId),
              ),
            );
          if (!outcome)
            throw new ApiError(400, 'invalid_request', '未知市场结果');
          if (intent.kind === 'buy' || intent.kind === 'approveCollateral') {
            const limits = await readLimits(account, market);
            if (intent.kind === 'approveCollateral' && amount > limits.maxBuy)
              throw new ApiError(400, 'aboveMaximum', '授权金额超过单笔限额');
            const paid = await quoteBuy(indexed, tokenId, amount);
            const issue = tradeLimitIssue(paid, limits, limits.cumulative);
            if (issue)
              throw new ApiError(400, issue, '买入金额不符合 Router 限额');
          } else if (
            amount > (await outcomeBalance(market, account, tokenId))
          ) {
            throw new ApiError(400, 'outcomeBalance', '数量超过钱包持仓');
          }
          const request = {
            account,
            key,
            router,
            market,
            tokenId,
            amount,
            minimum: 'minimum' in intent ? intent.minimum : 0n,
          };
          return intent.kind === 'approveCollateral'
            ? encodeTradeAction({
                kind: intent.kind,
                request: { ...request, collateral },
              })
            : encodeTradeAction({ kind: intent.kind, request });
        })();
  const fees =
    feeStrategy === 'level'
      ? circleFees(feeStrategy, 0n, 0n)
      : await estimate(account, tx).then(({ gas, baseFee }) =>
          circleFees(feeStrategy, gas, baseFee),
        );
  return {
    walletId,
    contractAddress: tx.to,
    callData: tx.data,
    refId: key,
    ...fees,
  };
}
