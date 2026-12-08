import { createArcTestnet, ftLensV2Abi, powerCurveAbi } from 'kismet-sdk';
import { createPublicClient, http, type Address } from 'viem';

export const arcRpc = createPublicClient({
  chain: createArcTestnet({ rpcUrl: '/api/rpc', env: {} }),
  transport: http('/api/rpc', { retryCount: 0 }),
});

export async function readMarketSnapshot(market: Address, lens: Address) {
  const { ots, state } = await arcRpc.readContract({
    address: lens,
    abi: ftLensV2Abi,
    functionName: 'snapshotMarket',
    args: [market],
  });

  // Lens 的价格已截断到 USDC 的 6 位。用同一批链上供应在 PowerCurve
  // 查询 18 位边际价格，和索引的价格精度与概率分母保持一致。
  const prices = new Map<bigint, Promise<bigint>>();
  const outcomes = await Promise.all(
    ots.map(async ({ tokenId, supply }) => {
      let price = prices.get(supply);
      if (!price) {
        price = arcRpc.readContract({
          address: state.curve,
          abi: powerCurveAbi,
          functionName: 'simMarginalPrice',
          args: [supply],
        });
        prices.set(supply, price);
      }
      return {
        tokenId: tokenId.toString(),
        price: (await price).toString(),
        supply: supply.toString(),
      };
    }),
  );
  return { outcomes, pool: state.totalMarketCap.toString() };
}

export function readCurveTick(curve: Address) {
  return arcRpc.readContract({
    address: curve,
    abi: powerCurveAbi,
    functionName: 'tick',
  });
}
