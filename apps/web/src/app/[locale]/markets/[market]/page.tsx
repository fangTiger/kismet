import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MarketDetail } from '../../../../components/market/market-detail';
import type { Locale } from '../../../../i18n/routing';
import { marketTitle } from '../../../../lib/market-data';
import {
  loadMarketDetails,
  loadMarketTrades,
} from '../../../../server/browse/market-pages';

type Params = Promise<{ locale: Locale; market: string }>;

export async function generateMetadata({
  params,
}: {
  params: Params;
}): Promise<Metadata> {
  const { market, locale } = await params;
  const [{ details }, t] = await Promise.all([
    loadMarketDetails(market),
    getTranslations({ locale, namespace: 'Site' }),
  ]);
  const title = marketTitle(details, locale);
  const description =
    details.rules || details.evidenceRequirements || t('description');
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: 'Kismet',
      type: 'website',
      locale: locale === 'zh' ? 'zh_CN' : 'en_US',
    },
  };
}

export default async function MarketPage({ params }: { params: Params }) {
  const { market } = await params;
  const { details, lens, tradeDeployment } = await loadMarketDetails(market);
  const trades = await loadMarketTrades(details.market);
  return (
    <MarketDetail
      key={details.market}
      initial={details}
      trades={trades}
      lens={lens}
      deployment={tradeDeployment}
      now={Math.floor(Date.now() / 1000)}
    />
  );
}
