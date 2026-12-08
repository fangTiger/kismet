import { rpcResultSchemas } from 'kismet-api';
import {
  arcTransactionFees,
  ftControllerV2Abi,
  ftMarketV2Abi,
  kismetRouterAbi,
  powerCurveAbi,
} from 'kismet-sdk';
import { erc20Abi, isAddressEqual, type Address } from 'viem';
import type { MarketDetails } from '../market-data';
import { arcRpc } from '../market-rpc';
import { TradeFailure } from './errors';
import { getQuote, type TradeSide } from './quote';

export interface TradeDeployment {
  router: Address;
  controller: Address;
  collateral: Address;
}

export type TradeMarket = Pick<
  MarketDetails,
  'market' | 'curve' | 'collateral'
>;

export async function readTradeHead() {
  const raw = await arcRpc.request({
    method: 'eth_getBlockByNumber',
    params: ['latest', false],
  });
  const block = rpcResultSchemas.eth_getBlockByNumber.parse(raw);
  return {
    blockNumber: BigInt(block.number),
    timestamp: BigInt(block.timestamp),
    gasPrice:
      BigInt(block.baseFeePerGas) + arcTransactionFees(0n).maxPriorityFeePerGas,
    fees: arcTransactionFees(BigInt(block.baseFeePerGas)),
  };
}

export async function readTradeMarket(
  deployment: TradeDeployment,
  market: TradeMarket,
) {
  if (!isAddressEqual(deployment.collateral, market.collateral))
    throw new TradeFailure('unsupportedMarket');
  const { timestamp, blockNumber, gasPrice } = await readTradeHead();
  const router = {
    address: deployment.router,
    abi: kismetRouterAbi,
    blockNumber,
  } as const;
  const [[, feeBps], [minBuy, maxBuy, maxPerMarket], tick, paused, state] =
    await Promise.all([
      arcRpc.readContract({ ...router, functionName: 'integratorConfig' }),
      arcRpc.readContract({ ...router, functionName: 'tradeLimits' }),
      arcRpc.readContract({
        address: market.curve,
        abi: powerCurveAbi,
        blockNumber,
        functionName: 'tick',
      }),
      arcRpc.readContract({
        address: deployment.controller,
        abi: ftControllerV2Abi,
        blockNumber,
        functionName: 'isPaused',
      }),
      arcRpc.readContract({
        address: market.market,
        abi: ftMarketV2Abi,
        blockNumber,
        functionName: 'readState',
      }),
    ]);
  const closed =
    state.answer !== 0n || state.isFinalised || timestamp >= state.timestampEnd;
  const status: 'closed' | 'upcoming' | 'paused' | undefined = closed
    ? 'closed'
    : timestamp < state.timestampStart
      ? 'upcoming'
      : paused
        ? 'paused'
        : undefined;
  return {
    feeBps,
    tick,
    status,
    blockNumber,
    gasPrice,
    pool: state.totalMarketCap,
    limits: { minBuy, maxBuy, maxPerMarket },
  };
}

export async function readTradeQuote(
  market: TradeMarket,
  tokenId: bigint,
  side: TradeSide,
  amount: bigint,
  {
    feeBps,
    tick,
    blockNumber,
  }: Pick<TradeMarketState, 'feeBps' | 'tick' | 'blockNumber'>,
) {
  const curve = {
    address: market.curve,
    abi: powerCurveAbi,
    blockNumber,
  } as const;
  let supply: bigint | undefined;
  const quote = await getQuote(
    {
      mintByBudget: (budget) =>
        arcRpc.readContract({
          ...curve,
          functionName: 'calOtDeltaByMintCost',
          args: [market.market, tokenId, budget, '0x'],
        }),
      mint: (quantity) =>
        arcRpc.readContract({
          ...curve,
          functionName: 'calMintCostByOtDelta',
          args: [market.market, tokenId, quantity, '0x'],
        }),
      redeem: (quantity) =>
        arcRpc.readContract({
          ...curve,
          functionName: 'calRedeemValueByOtDelta',
          args: [market.market, tokenId, quantity, '0x'],
        }),
      marginal: async () => {
        supply = await arcRpc.readContract({
          address: market.market,
          abi: ftMarketV2Abi,
          blockNumber,
          functionName: 'totalSupply',
          args: [tokenId],
        });
        return arcRpc.readContract({
          ...curve,
          functionName: 'simMarginalPrice',
          args: [supply],
        });
      },
    },
    { side, amount, tick, feeBps },
  );
  return { ...quote, supply };
}

export type TradeMarketState = Awaited<ReturnType<typeof readTradeMarket>>;

export async function readTradeAccount(
  deployment: TradeDeployment,
  market: TradeMarket,
  account: Address,
  tokenId: bigint,
  blockNumber: bigint,
) {
  const usdc = {
    address: deployment.collateral,
    abi: erc20Abi,
    blockNumber,
  } as const;
  const ot = {
    address: market.market,
    abi: ftMarketV2Abi,
    blockNumber,
  } as const;
  const [
    balance,
    gasBalance,
    otBalance,
    usdcAllowance,
    otAllowance,
    cumulative,
  ] = await Promise.all([
    arcRpc.readContract({
      ...usdc,
      functionName: 'balanceOf',
      args: [account],
    }),
    arcRpc.getBalance({ address: account, blockNumber }),
    arcRpc.readContract({
      ...ot,
      functionName: 'balanceOf',
      args: [account, tokenId],
    }),
    arcRpc.readContract({
      ...usdc,
      functionName: 'allowance',
      args: [account, deployment.router],
    }),
    arcRpc.readContract({
      ...ot,
      functionName: 'allowance',
      args: [account, deployment.router, tokenId],
    }),
    arcRpc.readContract({
      address: deployment.router,
      abi: kismetRouterAbi,
      blockNumber,
      functionName: 'cumulativePaid',
      args: [account, market.market],
    }),
  ]);
  return {
    balance,
    gasBalance,
    otBalance,
    usdcAllowance,
    otAllowance,
    cumulative,
  };
}

export type TradeAccount = Awaited<ReturnType<typeof readTradeAccount>>;
