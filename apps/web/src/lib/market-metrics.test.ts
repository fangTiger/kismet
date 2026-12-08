import { expect, it } from 'vitest';
import {
  chartPriceStep,
  formatChartMarketCap,
  minimumChartRange,
} from './chart-scale';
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

it('市值刻度按量级显示，并拉开平直曲线的范围', () => {
  expect(formatChartMarketCap(1.066439, 'en')).toBe('$1.07');
  expect(formatChartMarketCap(2.95, 'zh')).toBe('$2.95');
  expect(formatChartMarketCap(38_600, 'en')).toBe('$38.6K');
  expect(formatChartMarketCap(0.004, 'en')).toBe('$0.004');
  expect(chartPriceStep(0.05)).toBe(0.01);
  const subCentStep = chartPriceStep(0.0099);
  expect(subCentStep).toBe(0.000001);
  expect(formatChartMarketCap(0.0101, 'en', subCentStep)).toBe('$0.0101');
  expect(formatChartMarketCap(0.0102, 'en', subCentStep)).toBe('$0.0102');
  const range = minimumChartRange(1.066432, 1.066439)!;
  expect(range.minValue).toBeLessThan(1.04);
  expect(range.maxValue).toBeGreaterThan(1.09);
  expect(minimumChartRange(1, 10)).toBeUndefined();
  expect(minimumChartRange(0, 0)?.minValue).toBe(0);
});
