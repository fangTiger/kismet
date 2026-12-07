import {
  ftLensV2Abi,
  ftMarketV2Abi,
  getAllOutcomeMask,
  OT_DECIMALS,
  powerCurveAbi,
  USDC_DECIMALS,
} from 'kismet-sdk';
import type { Address } from 'viem';
import type { MarketStatus } from '../market-data';
import { arcRpc } from '../market-rpc';
import { TradeFailure } from '../trade/errors';
import { readTradeHead } from '../trade/chain';
import { makeClaimPlan } from './claims';

const valueScale = 10n ** BigInt(2 * OT_DECIMALS - USDC_DECIMALS);

export async function readLivePosition(
  market: Address,
  lens: Address,
  account: Address,
  minBlock = 0n,
) {
  const { blockNumber, timestamp } = await readTradeHead();
  if (blockNumber < minBlock) throw new TradeFailure('network');
  // Lens 在同一个区块为各结果调用 ERC-6909 balanceOf，并返回当前供应与奖池。
  const { state, ots } = await arcRpc.readContract({
    address: lens,
    abi: ftLensV2Abi,
    functionName: 'getUserState',
    args: [market, account],
    blockNumber,
  });
  const balances = ots.map(({ tokenId, supply, otHolding }) => ({
    tokenId,
    supply,
    balance: otHolding,
  }));
  const plan =
    state.isFinalised && state.answer !== 0n
      ? makeClaimPlan(state.answer, state.totalMarketCap, balances)
      : undefined;
  const status: MarketStatus = state.isFinalised
    ? state.answer === getAllOutcomeMask(Number(state.numOutcomes))
      ? 'timeout'
      : 'finalised'
    : state.answer !== 0n
      ? 'resolved'
      : timestamp >= state.timestampEnd
        ? 'closed'
        : timestamp < state.timestampStart
          ? 'upcoming'
          : 'trading';
  return { balances, plan, status, blockNumber, curve: state.curve };
}

export function readOutcomeAllowance(
  market: Address,
  account: Address,
  router: Address,
  tokenId: bigint,
  blockNumber: bigint,
) {
  return arcRpc.readContract({
    address: market,
    abi: ftMarketV2Abi,
    functionName: 'allowance',
    args: [account, router, tokenId],
    blockNumber,
  });
}

export async function valueLivePosition(
  position: Awaited<ReturnType<typeof readLivePosition>>,
) {
  const losers = new Set(position.plan?.losers);
  const prices = new Map<bigint, Promise<bigint>>();
  return Promise.all(
    position.balances
      .filter(({ balance }) => balance > 0n)
      .map(async (outcome) => {
        const { tokenId, balance, supply } = outcome;
        const worthless = losers.has(tokenId);
        let price = prices.get(supply);
        if (!worthless && !price) {
          price = arcRpc.readContract({
            address: position.curve,
            abi: powerCurveAbi,
            functionName: 'simMarginalPrice',
            args: [supply],
            blockNumber: position.blockNumber,
          });
          prices.set(supply, price);
        }
        const estimatedValue = worthless
          ? 0n
          : ((await price!) * balance) / valueScale;
        return { tokenId, balance, worthless, estimatedValue };
      }),
  );
}
