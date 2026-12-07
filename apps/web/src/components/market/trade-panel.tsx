import { ArrowLeftRight, Info } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { MarketStatus } from '../../lib/market-data';
import { Button } from '../ui/button';

export function TradePanel({ status }: { status: MarketStatus }) {
  const t = useTranslations('Trade');
  const detail = useTranslations('Detail');
  const reason =
    status === 'upcoming'
      ? 'upcoming'
      : status === 'trading'
        ? 'pending'
        : 'closed';
  return (
    <aside className="surface trade-panel" aria-labelledby="trade-title">
      <h2 id="trade-title">
        <ArrowLeftRight aria-hidden="true" className="size-5" />
        {t('title')}
      </h2>
      <Button disabled className="w-full" aria-describedby="trade-reason">
        {t('title')}
      </Button>
      <p id="trade-reason" className="small-copy">
        {t(reason)}
      </p>
      <p className="risk-copy">
        <Info aria-hidden="true" className="size-4 shrink-0" />
        {detail('risk')}
      </p>
    </aside>
  );
}
