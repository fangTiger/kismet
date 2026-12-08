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

it('终裁曲线以当前市值收尾，保留之前的历史点', async () => {
  const { marketCapSeries } = await import('./market-data');
  const history = {
    market: '0x0000000000000000000000000000000000000001',
    tokenId: '1',
    granularity: '1h',
    from: '10',
    to: '50',
    points: [
      {
        bucketStart: '10',
        supply: '1000000000000000000',
        price: '1000000000000000000',
      },
    ],
  } as const;
  const response = { ...history, points: [...history.points] };
  expect(
    marketCapSeries(response, { marketCap: '300000' }, 'finalised', 75),
  ).toEqual([
    { time: 10, value: 1 },
    { time: 49, value: 1 },
    { time: 75, value: 0.3 },
  ]);
  expect(
    marketCapSeries(response, { marketCap: '1000000' }, 'finalised', 75).at(-1),
  ).toEqual({ time: 75, value: 1 });
  expect(
    marketCapSeries(response, { marketCap: '300000' }, 'trading', 75),
  ).toEqual([
    { time: 10, value: 1 },
    { time: 49, value: 1 },
  ]);
});
