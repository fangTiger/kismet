import type { Locale } from '../i18n/routing';

const compactUnits = [
  { divisor: 1e12, suffix: 'T' },
  { divisor: 1e9, suffix: 'B' },
  { divisor: 1e6, suffix: 'M' },
  { divisor: 1e3, suffix: 'K' },
];

export function formatChartMarketCap(
  value: number,
  locale: Locale,
  step = chartPriceStep(Math.abs(value)),
) {
  const amount = Math.abs(value);
  const unit = compactUnits.find(({ divisor }) => amount >= divisor);
  const decimals = unit ? 3 : step < 0.01 ? 6 : 2;
  const number = new Intl.NumberFormat(locale, {
    minimumFractionDigits: !unit && amount >= 0.01 ? 2 : 0,
    maximumFractionDigits: decimals,
  });
  return `${value < 0 ? '−' : ''}$${number.format(amount / (unit?.divisor ?? 1))}${unit?.suffix ?? ''}`;
}

export function chartPriceStep(max: number) {
  return max >= 0.01 ? 0.01 : 0.000001;
}

export function minimumChartRange(min: number, max: number) {
  // 给平直或变化极小的曲线留出足够的刻度间隔。
  const span = Math.max(max * 0.12, chartPriceStep(max) * 8);
  if (max - min >= span) return;
  const lower = Math.max(0, (max + min - span) / 2);
  return { minValue: lower, maxValue: lower + span };
}
