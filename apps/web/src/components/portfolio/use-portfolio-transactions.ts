'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { Address, Hash } from 'viem';
import {
  claimPayout,
  executeMarketClaim,
  type ApprovalStep,
} from '../../lib/portfolio/claims';
import {
  readLivePosition,
  readOutcomeAllowance,
} from '../../lib/portfolio/positions';
import { postUser, UserApiError } from '../../lib/portfolio/user-api';
import { TradeFailure, tradeError } from '../../lib/trade/errors';
import type { TradeReceipt, TradeStage } from '../../lib/trade/executor';
import { useTermsGate } from '../compliance/terms-gate';
import { externalTradeExecutor } from '../../lib/trade/external';
import { indexTradeReceipt } from '../../lib/trade/index-receipt';
import {
  refreshIndexedMarket,
  refreshUserQueries,
} from '../../lib/trade/refresh';

export type PortfolioDeployment = { lens: Address; router: Address };

type Activity = {
  target: Address;
  stage?: TradeStage;
  approval?: ApprovalStep;
  badgeError?: 'badgeAlreadyClaimed' | 'badgeIneligible';
  payout?: bigint;
  indexing?: 'waiting' | 'unavailable';
};

let operationSequence = 0;

export function usePortfolioTransactions(
  account: Address,
  deployment: PortfolioDeployment,
) {
  const executor = externalTradeExecutor(useConfig(), useTermsGate());
  const queryClient = useQueryClient();
  const locked = useRef(false);
  const minBlock = useRef(0n);
  const [busy, setBusy] = useState(false);
  const [activities, setActivities] = useState<Record<string, Activity>>({});
  const [claimed, setClaimed] = useState<
    Record<
      string,
      {
        hash: Hash;
        block: bigint;
        kind: 'claim' | 'claimBadge';
      }
    >
  >({});
  const pending = executor.pendingConfirmation(account);

  function update(target: Address, activity: Omit<Activity, 'target'>) {
    setActivities((prior) => ({
      ...prior,
      [target]: { ...prior[target], ...activity, target },
    }));
  }

  function observe(target: Address) {
    return (stage: TradeStage, approval?: ApprovalStep) => {
      update(target, { stage, approval });
    };
  }

  async function run(target: Address, action: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setActivities((prior) => ({ ...prior, [target]: { target } }));
    try {
      await action();
    } catch (error) {
      const code = error instanceof UserApiError ? error.code : undefined;
      if (code === 'badge_already_claimed' || code === 'badge_ineligible') {
        update(target, {
          badgeError:
            code === 'badge_already_claimed'
              ? 'badgeAlreadyClaimed'
              : 'badgeIneligible',
        });
        void refreshUserQueries(queryClient, account);
      } else {
        setActivities((prior) =>
          prior[target]?.stage?.phase === 'failure'
            ? prior
            : {
                ...prior,
                [target]: {
                  target,
                  stage: { phase: 'failure', issue: tradeError(error) },
                },
              },
        );
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function advanceBlock(receipt: TradeReceipt) {
    if (minBlock.current < receipt.blockNumber)
      minBlock.current = receipt.blockNumber;
  }

  function record(
    target: Address,
    receipt: TradeReceipt,
    kind: 'claim' | 'claimBadge' | 'buy' | 'sell',
  ) {
    if (kind === 'claim') {
      advanceBlock(receipt);
      update(target, { payout: claimPayout(receipt, target, account) });
    }
    if (kind === 'claimBadge') {
      queryClient.setQueryData(
        ['portfolio-badge', account],
        (prior: object | undefined) =>
          prior && { ...prior, claimed: true, txHash: receipt.transactionHash },
      );
    }
    if (kind === 'claim' || kind === 'claimBadge')
      setClaimed((prior) => ({
        ...prior,
        [target]: {
          hash: receipt.transactionHash,
          block: receipt.blockNumber,
          kind,
        },
      }));

    if (kind !== 'claimBadge') {
      void queryClient.invalidateQueries({
        queryKey: ['portfolio-position', account, target],
      });
      void queryClient.invalidateQueries({ queryKey: ['market-snapshot'] });
    }
    update(target, { indexing: 'waiting' });
    void indexTradeReceipt(receipt.transactionHash, account)
      .then(async (block) => {
        await Promise.all([
          refreshUserQueries(queryClient, account),
          kind !== 'claimBadge' &&
            refreshIndexedMarket(queryClient, target, block),
        ]);
        update(target, { indexing: undefined });
      })
      .catch(() => update(target, { indexing: 'unavailable' }));
  }

  const nextKey = (target: Address) =>
    [account, target, 'portfolio', ++operationSequence].join('/');

  function claim(market: Address) {
    return run(market, async () => {
      const { lens, router } = deployment;
      const position = await readLivePosition(
        market,
        lens,
        account,
        minBlock.current,
      );
      if (!position.plan?.outcomes.length) {
        void queryClient.invalidateQueries({
          queryKey: ['portfolio-position', account, market],
        });
        throw new TradeFailure('failed');
      }
      const receipt = await executeMarketClaim(
        executor,
        { account, market, router, key: nextKey(market) },
        position.plan,
        (tokenId) =>
          readOutcomeAllowance(
            market,
            account,
            router,
            tokenId,
            position.blockNumber,
          ),
        observe(market),
      );
      if (receipt) record(market, receipt, 'claim');
    });
  }

  function claimBadge(badge: Address) {
    return run(badge, async () => {
      const { badgeType, expiry, signature } = await postUser('claimBadge', {
        address: account,
      });
      const receipt = await executor.claimBadge(
        {
          key: nextKey(badge),
          account,
          badge,
          badgeType: BigInt(badgeType),
          expiry: BigInt(expiry),
          signature,
        },
        observe(badge),
      );
      record(badge, receipt, 'claimBadge');
    });
  }

  function resume() {
    if (!pending) return;
    const { kind, request } = pending.action;
    const target = 'badge' in request ? request.badge : request.market;
    return run(target, async () => {
      const receipt = await executor.resume(account, observe(target));
      advanceBlock(receipt);
      if (kind !== 'approveOutcome' && kind !== 'approveCollateral')
        record(target, receipt, kind);
    });
  }

  return {
    pending,
    resume,
    claim,
    claimBadge,
    activities,
    claimed,
    busy,
    minBlock,
  };
}

export type PortfolioTransactions = ReturnType<typeof usePortfolioTransactions>;
