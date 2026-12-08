'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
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
import { useCircleWallet } from '../wallet/circle-wallet';
import { useUserTradeExecutor } from '../wallet/use-user-wallet';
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
  const executor = useUserTradeExecutor();
  const circle = useCircleWallet();
  const keys = useRef(new Map<Address, string>());
  const badgeProof = useRef<{ badgeType: string; expiry: string; signature: `0x${string}` } | undefined>(undefined);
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
      const issue = tradeError(error);
      if (!['rejected', 'challengeExpired', 'network', 'receiptPending', 'circleSessionExpired', 'termsDeclined'].includes(issue)) {
        keys.current.delete(target);
        badgeProof.current = undefined;
      }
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
                  stage: { phase: 'failure', issue },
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

  function recordApproval(receipt: TradeReceipt) {
    advanceBlock(receipt);
    if (circle?.address)
      void indexTradeReceipt(receipt.transactionHash, account)
        .then(() => refreshUserQueries(queryClient, account)).catch(() => undefined);
  }

  function record(
    target: Address,
    receipt: TradeReceipt,
    kind: 'claim' | 'claimBadge' | 'buy' | 'sell',
  ) {
    keys.current.delete(target);
    if (kind === 'claim') {
      advanceBlock(receipt);
      update(target, { payout: claimPayout(receipt, target, account) });
    }
    if (kind === 'claimBadge') {
      badgeProof.current = undefined;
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

  function nextKey(target: Address) {
    if (!circle?.address) return [account, target, 'portfolio', ++operationSequence].join('/');
    const key = keys.current.get(target) ?? crypto.randomUUID();
    keys.current.set(target, key);
    return key;
  }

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
        circle?.address ? recordApproval : undefined,
      );
      if (receipt) record(market, receipt, 'claim');
    });
  }

  function claimBadge(badge: Address) {
    return run(badge, async () => {
      const prior = circle?.address && badgeProof.current;
      const fresh = prior && Number(prior.expiry) * 1000 > Date.now();
      if (!fresh) keys.current.delete(badge);
      const proof = fresh ? prior : await postUser('claimBadge', { address: account });
      if (circle?.address) badgeProof.current = proof;
      const { badgeType, expiry, signature } = proof;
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
      if (kind === 'approveOutcome' || kind === 'approveCollateral') recordApproval(receipt);
      else record(target, receipt, kind);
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
