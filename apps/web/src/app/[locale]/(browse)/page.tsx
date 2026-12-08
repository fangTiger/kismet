import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MarketList } from '../../../components/market/market-list';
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

export default async function MarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string | string[] }>;
}) {
  const now = new Date();
  const { q } = await searchParams;
  const query =
    (typeof q === 'string' ? q.trim().slice(0, 120) : '') || undefined;
  const { initial, featured } = await loadMarketList(now, query);
  return (
    <MarketList
      key={query}
      initial={initial}
      featured={featured}
      query={query}
      now={Math.floor(now.getTime() / 1000)}
    />
  );
}
