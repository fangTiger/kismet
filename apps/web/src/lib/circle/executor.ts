import type { Address, Hash } from 'viem';
import {
  createTradeExecutor,
  type TradeAction,
  type TradeReceipt,
} from '../trade/executor';
import { TradeFailure, tradeError, type TradeIssue } from '../trade/errors';
import type { CircleTransactionState } from 'kismet-api';

function wireIntent(
  { kind, request }: TradeAction,
  expiredChallengeId?: string,
) {
  const { key, account } = request;
  const common = { kind, key, account, expiredChallengeId };
  if ('badge' in request)
    return {
      ...common,
      badgeType: request.badgeType.toString(),
      expiry: request.expiry.toString(),
      signature: request.signature,
    };
  if (!('tokenId' in request)) return { ...common, market: request.market };
  const { market, tokenId, amount, minimum } = request;
  return {
    ...common,
    market,
    tokenId: tokenId.toString(),
    amount: amount.toString(),
    ...((kind === 'buy' || kind === 'sell') && { minimum: minimum.toString() }),
  };
}

type CircleTransaction = {
  state: CircleTransactionState;
  txHash: Hash | null;
  errorReason: string | null;
};

interface CircleExecution {
  ensureTerms: (address: Address) => Promise<void>;
  challenge: (
    intent: ReturnType<typeof wireIntent>,
  ) => Promise<{ challengeId: string }>;
  execute: (id: string) => Promise<{ transactionId?: string }>;
  lookup: (refId: string) => Promise<{ id: string } | undefined>;
  transaction: (id: string) => Promise<CircleTransaction>;
  receipt: (hash: Hash, action: TradeAction) => Promise<TradeReceipt>;
  pause?: (ms: number) => Promise<void>;
}

type Attempt = {
  expiredChallengeId?: string;
  transactionId?: string;
  submitted?: boolean;
};
const readableReasons = new Set<TradeIssue>([
  'balance',
  'gas',
  'slippage',
  'closed',
  'paused',
  'marketLimit',
  'belowMinimum',
  'aboveMaximum',
  'outcomeBalance',
  'allowance',
]);

export function createCircleExecutor(deps: CircleExecution) {
  const attempts = new Map<string, Attempt>();
  const pause =
    deps.pause ??
    ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  async function poll(key: string, attempt: Attempt) {
    // SDK 1.1.11 的合约回调未声明交易 ID，按业务引用补查。
    for (let remaining = 24; remaining > 0; remaining--) {
      let tx: CircleTransaction | undefined;
      try {
        attempt.transactionId ??= (await deps.lookup(key))?.id;
        if (attempt.transactionId)
          tx = await deps.transaction(attempt.transactionId);
      } catch (error) {
        if (tradeError(error) === 'circleSessionExpired')
          throw new TradeFailure('receiptPending');
        if (tradeError(error) !== 'network') throw error;
      }
      if (tx) {
        if ((tx.state === 'COMPLETE' || tx.state === 'CONFIRMED') && tx.txHash)
          return tx.txHash;
        if (tx.state === 'DENIED') throw new TradeFailure('circleDenied');
        if (tx.state === 'CANCELLED') throw new TradeFailure('circleCancelled');
        if (tx.state === 'FAILED') {
          const reason = tx.errorReason as TradeIssue;
          throw new TradeFailure(
            readableReasons.has(reason) ? reason : 'failed',
          );
        }
      }
      await pause(2_500);
    }
    throw new TradeFailure('receiptPending');
  }

  const keyFor = (action: TradeAction) =>
    `${action.request.account.toLowerCase()}:${action.request.key}`;
  return createTradeExecutor(
    async (action, confirming) => {
      const key = keyFor(action);
      const attempt = attempts.get(key) ?? {};
      attempts.set(key, attempt);
      if (!attempt.submitted) {
        await deps.ensureTerms(action.request.account);
        const { challengeId } = await deps.challenge(
          wireIntent(action, attempt.expiredChallengeId),
        );
        try {
          const result = await deps.execute(challengeId);
          attempt.transactionId = result.transactionId;
          attempt.submitted = true;
        } catch (error) {
          const issue = tradeError(error);
          if (issue === 'challengeExpired')
            attempt.expiredChallengeId = challengeId;
          if (issue === 'network' || issue === 'receiptPending') {
            // 回调丢失时只能查询原业务键，避免重复执行。
            attempt.submitted = true;
            throw new TradeFailure('receiptPending');
          }
          throw error;
        }
      }
      confirming();
      try {
        const hash = await poll(action.request.key, attempt);
        attempts.delete(key);
        return hash;
      } catch (error) {
        if (tradeError(error) !== 'receiptPending') attempts.delete(key);
        throw error;
      }
    },
    deps.receipt,
    (action, issue) => {
      const attempt = attempts.get(keyFor(action));
      return Boolean(
        attempt &&
        !attempt.submitted &&
        [
          'rejected',
          'challengeExpired',
          'network',
          'circleSessionExpired',
          'termsDeclined',
        ].includes(issue),
      );
    },
  );
}
