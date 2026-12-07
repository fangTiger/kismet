'use client';


import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '../../lib/format';
import { marketTimeoutAt } from '../../lib/market-data';
import { Countdown, useMarketTime } from './clock';

export function TimeoutNotice({ timestampEnd }: { timestampEnd: string }) {
  const t = useTranslations('Detail');
  const locale = useLocale();
  const now = useMarketTime();
  const target = marketTimeoutAt(timestampEnd);
  return (
    <p className="small-copy timeout-notice">
      {t('timeoutIfUnresolved', { date: formatDate(target, locale) })}
      {' · '}
      {now < Number(target) ? (
        <Countdown target={target} />
      ) : (
        t('timeoutEligible')
      )}
    </p>
  );
}
