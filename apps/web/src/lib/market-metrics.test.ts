import { expect, it } from 'vitest';
import * as metrics from './market-data';

it('换算六位 USDC 市值，并处理零市值与基准价', () => {
  expect(metrics.marketCap(100n * 10n ** 18n, 2n * 10n ** 17n)).toBe(
    20_000_000n,
  );
  expect(metrics.potentialMultiple(50_000_000n, 20_000_000n)).toBe(2.5);
  expect(metrics.potentialMultiple(10n, 0n)).toBeNull();
  expect(metrics.priceChange(21n, 20n)).toBe(5);
  expect(metrics.priceChange(15n, 20n)).toBe(-25);
  expect(metrics.priceChange(15n, 0n)).toBeNull();
});

it('按买入后份额和扣除两类费用后的奖池估计领取', () => {
  expect(
    metrics.estimatedWinningPayout(100n, 900n, 820n, {
      ot: 100n,
      collateral: 200n,
      protocolFee: 10n,
      integratorFee: 10n,
    }),
  ).toBe(200n);
});
