import { ftMarketV2Abi, kismetBadgeAbi, kismetRouterAbi } from 'kismet-sdk';
import { encodeFunctionData, erc20Abi } from 'viem';
import type { TradeAction } from './executor';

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
