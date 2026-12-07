import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MarketList } from '../../../components/market/market-list';
import { Link } from '../../../i18n/navigation';
import type { Locale } from '../../../i18n/routing';
import { loadMarketList } from '../../../server/browse/market-pages';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Markets' });
  return {
    title: t('title'),
    description: t('description'),
    openGraph: {
      title: t('title'),
      description: t('description'),
      siteName: 'Kismet',
      type: 'website',
      locale: locale === 'zh' ? 'zh_CN' : 'en_US',
    },
  };
}

export default async function MarketsPage() {
  const now = new Date();
  const [initial, t, compliance] = await Promise.all([
    loadMarketList(now),
    getTranslations('Markets'),
    getTranslations('Compliance'),
  ]);
  return (
    <>
      <div className="market-intro">
        <h1>{t('title')}</h1>
        <p>{t('description')}</p>
        <p className="risk-copy">
          {compliance('riskShort')} <Link href="/risk" className="underline">{compliance('risk')}</Link>
        </p>
      </div>
      <MarketList initial={initial} now={Math.floor(now.getTime() / 1000)} />
    </>
  );
}
