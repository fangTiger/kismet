'use client';

import { useLocale } from 'next-intl';
import { formatMarketMoney } from '../../lib/format';

export function Pnl({
  value,
  percent,
}: {
  value?: string | bigint | null;
  percent?: number | null;
}) {
  const locale = useLocale();
  if (value == null) return <>—</>;
  const amount = BigInt(value);
  return (
    <span
      className="pnl-value"
      data-direction={amount > 0n ? 'up' : amount < 0n ? 'down' : 'flat'}
    >
      {amount > 0n ? '+' : ''}
      {formatMarketMoney(amount, locale, false)}
      {percent != null && (
        <small>
          {new Intl.NumberFormat(locale, {
            style: 'percent',
            maximumFractionDigits: 2,
            signDisplay: 'exceptZero',
          }).format(percent / 100)}
        </small>
      )}
    </span>
  );
}
