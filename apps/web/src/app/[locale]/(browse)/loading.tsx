import { getTranslations } from 'next-intl/server';
import { MarketSkeleton } from '../../../components/market/market-skeleton';

export default async function Loading() {
  const t = await getTranslations('Markets');
  return (
    <>
      <div className="market-intro">
        <h1>{t('title')}</h1>
        <p>{t('description')}</p>
      </div>
      <MarketSkeleton label={t('loading')} />
    </>
  );
}
