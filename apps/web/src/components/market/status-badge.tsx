'use client';

import { useTranslations } from 'next-intl';
import type { MarketStatus } from '../../lib/market-data';

export function StatusBadge({ status }: { status: MarketStatus }) {
  const t = useTranslations('Status');
  return (
    <span className="status-badge" data-status={status}>
      <span className="status-dot" aria-hidden="true" />
      {t(status)}
    </span>
  );
}
