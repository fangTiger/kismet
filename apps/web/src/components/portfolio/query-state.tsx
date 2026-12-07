'use client';

import { useTranslations } from 'next-intl';
import { Button } from '../ui/button';

export function QueryState({
  error,
  loading,
  empty,
  retry,
}: {
  error?: boolean;
  loading?: boolean;
  empty: string;
  retry: () => unknown;
}) {
  const t = useTranslations('Portfolio');
  const markets = useTranslations('Markets');
  if (error) {
    return (
      <div className="portfolio-query" role="status">
        <p>{t('loadError')}</p>
        <Button variant="outline" onClick={() => void retry()}>
          {markets('retry')}
        </Button>
      </div>
    );
  }
  return (
    <p className="small-copy" role="status">
      {loading ? markets('loading') : empty}
    </p>
  );
}
