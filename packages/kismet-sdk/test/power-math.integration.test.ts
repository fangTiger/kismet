import { createPublicClient, createTestClient, http, parseAbi } from 'viem';
import { foundry } from 'viem/chains';
import { expect, inject, it } from 'vitest';
import { getDeployment } from '../src/deployment.js';
import {
  calMarginalPrice,
  calMintCostByOtDelta,
  calRedeemValueByOtDelta,
  powerCurveParams,
  quoteBuyWithCollateral,
} from '../src/math/index.js';

const abi = parseAbi([
  'function simMarginalPrice(uint256 supply) view returns (uint256)',
  'function calMintCostByOtDelta(address market, uint256 tokenId, uint256 amount, bytes data) view returns (uint256, uint256)',
  'function calRedeemValueByOtDelta(address market, uint256 tokenId, uint256 amount, bytes data) view returns (uint256, uint256)',
  'function calOtDeltaByMintCost(address market, uint256 tokenId, uint256 collateral, bytes data) view returns (uint256, uint256)',
  'function timestampStart() view returns (uint128)',
  'function timestampEnd() view returns (uint128)',
  'function feeRate() view returns (uint80)',
]);

const rpcUrl = inject('anvilRpcUrl');
const market = inject('powerMarket');
const address = inject('powerCurve');
const publicClient = createPublicClient({
  chain: foundry,
  transport: http(rpcUrl, { batch: true }),
});
const testClient = createTestClient({
  chain: foundry,
  mode: 'anvil',
  transport: http(rpcUrl),
});
const contract = { address, abi } as const;

// 固定种子使每个随机案例都可复现，覆盖赎回税供应量的三个区间。
function samples(tick: bigint, count: number) {
  let rngState = 0x9e3779b9;
  function next() {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return BigInt(rngState >>> 0);
  }
  const tickRanges = [
    100n,
    1_000_000n,
    100_000_000n,
    1_000_000_000n,
    4_000_000_000n,
  ];
  return Array.from({ length: count }, (_, index) => {
    const supplyTicks = 1n + (next() % tickRanges[index % tickRanges.length]);
    return {
      supply: supplyTicks * tick,
      buy: (1n + (next() % (1n + supplyTicks / 10n))) * tick,
      sell: (1n + (next() % supplyTicks)) * tick,
    };
  });
}

it('256 组固定种子随机数据逐位匹配 PowerCurve 边际价与买卖报价', async () => {
  const deployment = getDeployment('release');
  const curve = powerCurveParams(deployment.config.curveParams);
  const fixture = { address: market, abi } as const;
  const [timestampStart, timestampEnd, feeRate] = await Promise.all([
    publicClient.readContract({ ...fixture, functionName: 'timestampStart' }),
    publicClient.readContract({ ...fixture, functionName: 'timestampEnd' }),
    publicClient.readContract({ ...fixture, functionName: 'feeRate' }),
  ]);
  expect(feeRate).toBe(deployment.config.protocolFeeRate);
  const timestamps = [
    timestampStart - 1n,
    (timestampStart + timestampEnd) / 2n + 1n,
    timestampEnd - 1n,
    timestampEnd + 1n,
  ];
  const casesPerTimestamp = 64;
  const cases = samples(curve.tick, timestamps.length * casesPerTimestamp);

  const snapshot = await testClient.snapshot();
  try {
    for (const [index, timestampCurrent] of timestamps.entries()) {
      await testClient.setNextBlockTimestamp({ timestamp: timestampCurrent });
      await testClient.mine({ blocks: 1 });
      const offset = index * casesPerTimestamp;
      const batch = cases.slice(offset, offset + casesPerTimestamp);
      await Promise.all(
        batch.map(async ({ supply, buy, sell }) => {
          const [marginal, mint, redeem] = await Promise.all([
            publicClient.readContract({
              ...contract,
              functionName: 'simMarginalPrice',
              args: [supply],
            }),
            publicClient.readContract({
              ...contract,
              functionName: 'calMintCostByOtDelta',
              args: [market, supply, buy, '0x'],
            }),
            publicClient.readContract({
              ...contract,
              functionName: 'calRedeemValueByOtDelta',
              args: [market, supply, sell, '0x'],
            }),
          ]);
          const state = {
            supply,
            feeRate,
            timestampStart,
            timestampEnd,
            timestampCurrent,
          };
          expect(calMarginalPrice(curve, supply), `供应量 ${supply}`).toBe(
            marginal,
          );
          expect(
            calMintCostByOtDelta(curve, state, buy),
            `供应量 ${supply}，买入 ${buy}`,
          ).toEqual({
            collateralFromUser: mint[0],
            collateralToTreasury: mint[1],
          });
          expect(
            calRedeemValueByOtDelta(curve, state, sell),
            `供应量 ${supply}，卖出 ${sell}，时间 ${timestampCurrent}`,
          ).toEqual({
            collateralToUser: redeem[0],
            collateralToTreasury: redeem[1],
          });
        }),
      );
    }
  } finally {
    await testClient.revert({ id: snapshot });
  }
}, 60_000);

it('按预算报价使用 Router 扣除集成费后的预算，匹配链上默认求解器', async () => {
  const { config } = getDeployment('release');
  const curve = powerCurveParams(config.curveParams);
  const feeRate = config.protocolFeeRate;
  const integratorFeeBps = BigInt(config.integratorFeeBps);
  await Promise.all(
    Array.from({ length: 24 }, async (_, index) => {
      const supply = BigInt(index * 259) * 10n ** 18n;
      const budget = BigInt(1_234_567 + index * 702_133);
      const budgetAfterFee = budget - (budget * integratorFeeBps) / 10_000n;
      const expected = await publicClient.readContract({
        ...contract,
        functionName: 'calOtDeltaByMintCost',
        args: [market, supply, budgetAfterFee, '0x'],
      });
      const quote = quoteBuyWithCollateral(
        curve,
        { supply, feeRate },
        budget,
        integratorFeeBps,
      );
      expect(
        [quote.otDelta, quote.collateralFromUser],
        `预算 ${budget}，供应量 ${supply}`,
      ).toEqual(expected);
      expect(quote.totalCollateral).toBeLessThanOrEqual(budget);
    }),
  );
});
