import { ftMarketV2Abi, kismetBadgeAbi, kismetRouterAbi } from 'kismet-sdk';
import {
  encodeFunctionData,
  erc20Abi,
  isAddressEqual,
  TransactionReceiptNotFoundError,
  type Hash,
} from 'viem';
import type { Config } from 'wagmi';
import { getAccount, sendTransaction } from 'wagmi/actions';
import { arcRpc } from '../market-rpc';
import { walletChain } from '../wallet-config';
import { readTradeHead } from './chain';
import { TradeFailure, tradeError } from './errors';
import type { EnsureTermsConsent } from './terms-consent';
import { createTradeExecutor, type TradeAction } from './executor';
import { createWalletNonceGuard } from './wallet-nonce';

const executors = new WeakMap<Config, {
  executor: ReturnType<typeof createTradeExecutor>;
  ensureTerms: EnsureTermsConsent;
}>();
const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function encodeTradeAction(action: TradeAction) {
  if (action.kind === 'claim') {
    const { router, market, account } = action.request;
    return {
      to: router,
      data: encodeFunctionData({
        abi: kismetRouterAbi,
        functionName: 'claimAllSimple',
        args: [market, account],
      }),
    };
  }
  if (action.kind === 'claimBadge') {
    const { badge, badgeType, expiry, signature } = action.request;
    return {
      to: badge,
      data: encodeFunctionData({
        abi: kismetBadgeAbi,
        functionName: 'claim',
        args: [badgeType, expiry, signature],
      }),
    };
  }
  const { router, market, tokenId, amount, account, minimum } = action.request;
  switch (action.kind) {
    case 'approveCollateral':
      return {
        to: action.request.collateral,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: 'approve',
          args: [router, amount],
        }),
      };
    case 'approveOutcome':
      return {
        to: market,
        data: encodeFunctionData({
          abi: ftMarketV2Abi,
          functionName: 'approve',
          args: [router, tokenId, amount],
        }),
      };
    case 'buy':
      return {
        to: router,
        data: encodeFunctionData({
          abi: kismetRouterAbi,
          functionName: 'buyWithCollateral',
          args: [market, account, tokenId, amount, minimum, '0x', '0x'],
        }),
      };
    case 'sell':
      return {
        to: router,
        data: encodeFunctionData({
          abi: kismetRouterAbi,
          functionName: 'sellExactOt',
          args: [market, account, tokenId, amount, minimum, '0x'],
        }),
      };
  }
}

async function confirm(hash: Hash, action: TradeAction) {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const receipt = await arcRpc
      .getTransactionReceipt({ hash })
      .catch((error: unknown) => {
        if (
          !(error instanceof TransactionReceiptNotFoundError) &&
          tradeError(error) !== 'network'
        )
          throw new TradeFailure('receiptPending');
      });
    if (receipt?.status === 'success') return receipt;
    if (receipt?.status === 'reverted') {
      // 用区块执行前的状态只读重放，RPC 故障不改变已确认的回滚结果。
      try {
        await arcRpc.call({
          ...encodeTradeAction(action),
          account: action.request.account,
          blockNumber: receipt.blockNumber - 1n,
        });
      } catch (error) {
        if (tradeError(error) !== 'network') throw error;
      }
      throw new TradeFailure('failed');
    }
    await delay(2_000);
  }
  throw new TradeFailure('receiptPending');
}

export function externalTradeExecutor(config: Config, ensureTerms: EnsureTermsConsent) {
  const existing = executors.get(config);
  if (existing) {
    existing.ensureTerms = ensureTerms;
    return existing.executor;
  }
  const sendWithNonce = createWalletNonceGuard((address) =>
    arcRpc.getTransactionCount({ address, blockTag: 'pending' }),
  );
  const executor = createTradeExecutor(async (action) => {
    const from = action.request.account;
    await entry.ensureTerms(from);
    const tx = encodeTradeAction(action);
    const { fees } = await readTradeHead();
    await arcRpc.call({ ...tx, account: from });
    return sendWithNonce(from, tx, (nonce) => {
      const { address, chainId, connector } = getAccount(config);
      if (!address || !isAddressEqual(address, from))
        throw new TradeFailure('walletChanged');
      if (chainId !== walletChain.id) throw new TradeFailure('wrongChain');
      return sendTransaction(config, {
        ...tx,
        ...fees,
        account: from,
        chainId,
        connector,
        nonce,
      });
    });
  }, confirm);
  const entry = { executor, ensureTerms };
  executors.set(config, entry);
  return executor;
}
