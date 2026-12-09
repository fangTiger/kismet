import {
  ftMarketV2Abi,
  getBlitzDeploymentFromEnv,
  getDeploymentFromEnv,
  kismetRouterAbi,
  powerCurveAbi,
} from 'kismet-sdk';
import { ApiError, apiErrorResponse } from '../api/http';
import { createArcServerClient } from '../arc-rpc';
import { withDb } from '../db/client';
import { writeDeploymentEnabled } from '../users/write-policy';
import { getQuote } from '../../lib/trade/quote';
import { createCircleApi } from './api';
import { createCircleRoutes } from './routes';

function runtimeRoutes() {
  const deployment = getDeploymentFromEnv();
  const rpc = createArcServerClient();
  const router = {
    address: deployment.addresses.router,
    abi: kismetRouterAbi,
  } as const;
  const strategy = process.env.CIRCLE_FEE_STRATEGY ?? 'explicit';
  if (strategy !== 'level' && strategy !== 'explicit')
    throw new ApiError(503, 'circle_unavailable', 'Circle 费用策略无效');
  return createCircleRoutes(withDb, {
    deployment,
    circle: createCircleApi(process.env.CIRCLE_API_KEY),
    canWrite: writeDeploymentEnabled,
    feeStrategy: strategy,
    blitz: () => {
      const blitz = getBlitzDeploymentFromEnv();
      return blitz && { deployment: blitz, rpc };
    },
    async readLimits(account, market) {
      const [[minBuy, maxBuy, maxPerMarket], cumulative] = await Promise.all([
        rpc.readContract({ ...router, functionName: 'tradeLimits' }),
        rpc.readContract({
          ...router,
          functionName: 'cumulativePaid',
          args: [account, market],
        }),
      ]);
      return { minBuy, maxBuy, maxPerMarket, cumulative };
    },
    async quoteBuy({ curve, market }, tokenId, amount) {
      const blockNumber = await rpc.getBlockNumber();
      const curveCall = {
        address: curve,
        abi: powerCurveAbi,
        blockNumber,
      } as const;
      const [[, feeBps], tick] = await Promise.all([
        rpc.readContract({
          ...router,
          functionName: 'integratorConfig',
          blockNumber,
        }),
        rpc.readContract({ ...curveCall, functionName: 'tick' }),
      ]);
      const quote = await getQuote(
        {
          mintByBudget: (budget) =>
            rpc.readContract({
              ...curveCall,
              functionName: 'calOtDeltaByMintCost',
              args: [market, tokenId, budget, '0x'],
            }),
          mint: (quantity) =>
            rpc.readContract({
              ...curveCall,
              functionName: 'calMintCostByOtDelta',
              args: [market, tokenId, quantity, '0x'],
            }),
          redeem: (quantity) =>
            rpc.readContract({
              ...curveCall,
              functionName: 'calRedeemValueByOtDelta',
              args: [market, tokenId, quantity, '0x'],
            }),
          marginal: async () => 0n,
        },
        { side: 'buy', amount, tick, feeBps },
      );
      return quote.collateral;
    },
    outcomeBalance: (market, wallet, tokenId) =>
      rpc.readContract({
        address: market,
        abi: ftMarketV2Abi,
        functionName: 'balanceOf',
        args: [wallet, tokenId],
      }),
    async estimate(account, tx) {
      const [gas, block] = await Promise.all([
        rpc.estimateGas({ ...tx, account }),
        rpc.getBlock({ blockTag: 'latest' }),
      ]);
      if (block.baseFeePerGas == null)
        throw new ApiError(503, 'circle_unavailable', 'Arc 基础费用暂不可用');
      return { gas, baseFee: block.baseFeePerGas };
    },
  });
}

export async function runCircleRoute(
  operation: keyof ReturnType<typeof runtimeRoutes>,
  request: Request,
  id?: string,
) {
  try {
    return await runtimeRoutes()[operation](request, id);
  } catch {
    return apiErrorResponse(
      new ApiError(503, 'circle_unavailable', 'Circle 钱包服务暂不可用'),
      'circle-api',
      operation,
    );
  }
}
