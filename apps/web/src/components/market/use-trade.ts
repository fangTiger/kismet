'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usdcErc20ToNative } from 'kismet-sdk';
import { useEffect, useRef, useState } from 'react';
import type { Address } from 'viem';
import {
  readTradeAccount,
  readTradeMarket,
  readTradeQuote,
  type TradeAccount,
  type TradeDeployment,
  type TradeMarketState,
} from '../../lib/trade/chain';
import {
  TradeFailure,
  tradeError,
  type TradeIssue,
} from '../../lib/trade/errors';
import type {
  TradeReceipt,
  TradeRequest,
  TradeStage,
} from '../../lib/trade/executor';
import { useUserTradeExecutor, useUserWallet } from '../wallet/use-user-wallet';
import { useCircleWallet } from '../wallet/circle-wallet';
import { indexTradeReceipt } from '../../lib/trade/index-receipt';
import {
  refreshIndexedMarket,
  refreshUserQueries,
} from '../../lib/trade/refresh';
import {
  parseSlippage,
  parseTradeAmount,
  roundToTick,
  slippageMinimum,
  tradeLimitIssue,
  type Quote,
  type TradeSide,
} from '../../lib/trade/quote';
import type { MarketDetails } from '../../lib/market-data';

const noAmount = { quote: undefined, quoteIssue: undefined };
type QuoteResult = { quote?: Quote; quoteIssue?: TradeIssue };

async function readTicket(
  deployment: TradeDeployment,
  market: MarketDetails,
  token: bigint,
  side: TradeSide,
  account?: Address,
  amount?: bigint,
  minBlock = 0n,
) {
  const state = await readTradeMarket(deployment, market);
  if (state.blockNumber < minBlock) throw new TradeFailure('network');
  const [funds, quote] = await Promise.all([
    account &&
      readTradeAccount(deployment, market, account, token, state.blockNumber),
    amount !== undefined && !state.status
      ? readTradeQuote(market, token, side, amount, state)
          .then((quote): QuoteResult => ({ quote }))
          .catch((error): QuoteResult => ({ quoteIssue: tradeError(error) }))
      : noAmount,
  ]);
  return { state, funds, ...quote, quotedAt: Date.now() };
}

function requiredApproval(
  side: TradeSide,
  amount: bigint,
  quote: Quote | undefined,
  funds: TradeAccount,
) {
  return side === 'buy'
    ? funds.usdcAllowance < amount
    : quote !== undefined && funds.otAllowance < quote.ot;
}

function ticketIssue(
  side: TradeSide,
  amount: bigint | undefined,
  state: TradeMarketState,
  funds?: TradeAccount,
  quote?: Quote,
): TradeIssue | undefined {
  if (state.status) return state.status;
  if (side === 'buy' && quote) {
    const limit = tradeLimitIssue(
      quote.collateral,
      state.limits,
      funds?.cumulative ?? 0n,
    );
    if (limit) return limit;
  }
  if (!funds) return;
  if (
    side === 'sell' &&
    amount !== undefined &&
    roundToTick(amount, state.tick) > funds.otBalance
  )
    return 'outcomeBalance';
  if (side === 'buy' && quote && quote.collateral > funds.balance)
    return 'balance';
  const spend =
    side === 'buy' && quote ? usdcErc20ToNative(quote.collateral) : 0n;
  const approval =
    amount !== undefined && requiredApproval(side, amount, quote, funds);
  // 基本 gas 下限只用于识别明显不足，实际费用由钱包估算。
  const gasFloor = (approval ? 42_000n : 21_000n) * state.gasPrice;
  if (funds.gasBalance < spend + gasFloor) return 'gas';
}

let intentSequence = 0;

export function useTrade(
  market: MarketDetails,
  deployment: TradeDeployment,
  selection?: {
    token: string;
    onChange: (token: string) => void;
  },
) {
  const { address: account, wrongChain } = useUserWallet();
  const executor = useUserTradeExecutor();
  const circle = useCircleWallet();
  const circleDraft = useRef<
    { fingerprint: string; key: string; minimum: bigint } | undefined
  >(undefined);
  const queryClient = useQueryClient();
  const [side, setSide] = useState<TradeSide>('buy');
  const [localToken, setLocalToken] = useState(
    market.outcomes[0]?.tokenId ?? '',
  );
  const token = selection?.token ?? localToken;
  const setToken = selection?.onChange ?? setLocalToken;
  const [input, setInput] = useState('');
  const [slippage, setSlippage] = useState('1');
  const [customSlippage, setCustomSlippage] = useState('');
  const settledBlock = useRef(0n);
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState<TradeStage>();
  const [isApproval, setIsApproval] = useState(false);
  const [indexing, setIndexing] = useState<'waiting' | 'unavailable'>();
  const lock = useRef(false);
  const indexSequence = useRef(0);
  const pending = account ? executor.pendingConfirmation(account) : undefined;
  const amount = parseTradeAmount(side, input);
  const slippageBps = parseSlippage(
    slippage === 'custom' ? customSlippage : slippage,
  );
  const [debouncedAmount, setDebouncedAmount] = useState(amount);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedAmount(amount), 250);
    return () => window.clearTimeout(timer);
  }, [amount]);

  const activeAmount = amount === debouncedAmount ? amount : undefined;
  const tokenId = BigInt(token || '0');
  const query = useQuery({
    queryKey: [
      'trade-live',
      market.market,
      account,
      token,
      side,
      activeAmount?.toString(),
    ],
    queryFn: () =>
      readTicket(
        deployment,
        market,
        tokenId,
        side,
        account,
        activeAmount,
        settledBlock.current,
      ),
    refetchInterval: 5_000,
    staleTime: 0,
    enabled: Boolean(token),
  });
  const { quote, funds, state, quoteIssue, quotedAt } = query.data ?? {};
  const issue = query.isError
    ? tradeError(query.error)
    : ((state && ticketIssue(side, amount, state, funds, quote)) ??
      (input.trim() && amount === undefined ? 'invalidAmount' : undefined) ??
      (slippageBps === undefined ? 'invalidSlippage' : undefined) ??
      quoteIssue);
  const approval =
    funds &&
    amount !== undefined &&
    requiredApproval(side, amount, quote, funds);

  function resetFeedback() {
    if (!lock.current) setStage(undefined);
  }

  function onConfirmation(
    receipt: TradeReceipt,
    account: Address,
    receiptMarket: Address | undefined,
    approved: boolean,
  ) {
    if (settledBlock.current < receipt.blockNumber)
      settledBlock.current = receipt.blockNumber;
    if (approved && !circle?.address) return;
    const sequence = ++indexSequence.current;
    setIndexing('waiting');
    void indexTradeReceipt(receipt.transactionHash, account)
      .then(async (block) => {
        await Promise.all([
          receiptMarket &&
            refreshIndexedMarket(queryClient, receiptMarket, block),
          refreshUserQueries(queryClient, account),
        ]);
        if (sequence === indexSequence.current) setIndexing(undefined);
      })
      .catch(() => {
        if (sequence === indexSequence.current) setIndexing('unavailable');
      });
  }

  async function resume() {
    if (lock.current || !account || !pending) return;
    lock.current = true;
    setBusy(true);
    const approval =
      pending.action.kind === 'approveCollateral' ||
      pending.action.kind === 'approveOutcome';
    setIsApproval(approval);
    try {
      const receipt = await executor.resume(account, setStage);
      circleDraft.current = undefined;
      const request = pending.action.request;
      onConfirmation(
        receipt,
        account,
        'market' in request ? request.market : undefined,
        approval,
      );
    } catch (error) {
      setStage({
        phase: 'failure',
        issue: tradeError(error),
        hash: pending.hash,
      });
    } finally {
      void queryClient.invalidateQueries({ queryKey: ['trade-live'] });
      void queryClient.invalidateQueries({ queryKey: ['market-snapshot'] });
      lock.current = false;
      setBusy(false);
    }
  }

  async function submit() {
    if (
      lock.current ||
      wrongChain ||
      pending ||
      !account ||
      !quote ||
      issue ||
      amount === undefined ||
      slippageBps === undefined ||
      activeAmount === undefined
    )
      return;
    lock.current = true;
    setBusy(true);
    setStage(undefined);
    setIsApproval(Boolean(approval));
    let minimum = slippageMinimum(
      side === 'buy' ? quote.ot : quote.collateral,
      slippageBps,
    );
    const fingerprint = [
      account,
      market.market,
      side,
      token,
      amount,
      slippageBps,
      Boolean(approval),
    ].join('/');
    if (circle?.address && circleDraft.current?.fingerprint === fingerprint)
      minimum = circleDraft.current.minimum;
    try {
      const latest = await readTicket(
        deployment,
        market,
        tokenId,
        side,
        account,
        amount,
        settledBlock.current,
      );
      const failure =
        ticketIssue(side, amount, latest.state, latest.funds, latest.quote) ??
        latest.quoteIssue;
      if (failure) throw new TradeFailure(failure);
      if (!latest.quote || !latest.funds) throw new TradeFailure('network');
      const current = latest.quote;
      if ((side === 'buy' ? current.ot : current.collateral) < minimum)
        throw new TradeFailure('slippage');

      const needsApproval = requiredApproval(
        side,
        amount,
        current,
        latest.funds,
      );
      if (!approval && needsApproval) throw new TradeFailure('allowance');
      if (approval && !needsApproval) return;
      if (circle?.address && circleDraft.current?.fingerprint !== fingerprint)
        circleDraft.current = {
          fingerprint,
          key: crypto.randomUUID(),
          minimum,
        };
      const request: TradeRequest = {
        key:
          (circle?.address && circleDraft.current?.key) ||
          [account, market.market, side, token, amount, ++intentSequence].join(
            '/',
          ),
        account,
        router: deployment.router,
        market: market.market,
        tokenId,
        amount: side === 'buy' ? amount : current.ot,
        minimum,
      };
      const receipt = needsApproval
        ? side === 'buy'
          ? await executor.approveCollateral(
              { ...request, collateral: deployment.collateral },
              setStage,
            )
          : await executor.approveOutcome(request, setStage)
        : await executor[side](request, setStage);
      circleDraft.current = undefined;
      onConfirmation(receipt, account, market.market, needsApproval);
    } catch (error) {
      const issue = tradeError(error);
      if (
        ![
          'rejected',
          'challengeExpired',
          'network',
          'receiptPending',
          'circleSessionExpired',
          'termsDeclined',
        ].includes(issue)
      )
        circleDraft.current = undefined;
      // 执行器已有回执哈希时，保留哈希及失败原因。
      setStage((prior) =>
        prior?.phase === 'failure'
          ? prior
          : { phase: 'failure', issue: tradeError(error) },
      );
    } finally {
      void queryClient.invalidateQueries({
        queryKey: ['trade-live', market.market],
      });
      void queryClient.invalidateQueries({ queryKey: ['market-snapshot'] });
      lock.current = false;
      setBusy(false);
    }
  }

  return {
    account,
    wrongChain,
    approval,
    side,
    setSide,
    token,
    setToken,
    input,
    setInput,
    slippage,
    setSlippage,
    customSlippage,
    setCustomSlippage,
    slippageBps,
    quote,
    quotedAt,
    funds,
    state,
    issue,
    busy,
    stage,
    isApproval,
    indexing,
    submit,
    pending,
    resume,
    resetFeedback,
    quoting: Boolean(amount && !quote && !issue),
  };
}
