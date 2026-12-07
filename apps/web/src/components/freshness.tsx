'use client';

import { useQuery } from '@tanstack/react-query';
import { RefreshCw } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { formatRelativeTime } from '../lib/format';
import { readApi } from '../lib/read-api';

export function Freshness() {
  const t = useTranslations('Status');
  const locale = useLocale();
  const { data } = useQuery({
    queryKey: ['index-status'],
    queryFn: ({ signal }) => readApi('status', { signal }),
    refetchInterval: 60_000,
  });
  if (!data) return null;
  const { stale, indexLagSeconds: lag, expectedMaxLagSeconds } = data;
  if (!stale && (lag === null || lag <= expectedMaxLagSeconds)) return null;

  return (
    <div className="sync-notice" role="status">
      <RefreshCw aria-hidden="true" className="size-4 shrink-0" />
      <strong>{t('syncing')}</strong>
      <span>
        {lag === null
          ? t('lagUnknown')
          : t('lag', { time: formatRelativeTime('0', lag, locale) })}
      </span>
    </div>
  );
}
