import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { MarketDetail } from '../../../../components/market/market-detail';
import type { Locale } from '../../../../i18n/routing';
import { marketTitle } from '../../../../lib/market-data';
import { marketSharePaths } from '../../../../lib/share';
import { shareMetadata } from '../../../../server/social/data';
import {
  loadMarketDetails,
  loadMarketTrades,
  loadMarketHistory,
  loadRelatedMarkets,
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
  return shareMetadata(
    locale,
    marketSharePaths(locale, details.market),
    title,
    description,
  );
}

export default async function MarketPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: Promise<{ outcome?: string; trade?: string }>;
}) {
  const { market } = await params;
  const { details, lens, tradeDeployment } = await loadMarketDetails(market);
  const now = Math.floor(Date.now() / 1000);
  const [trades, history, related, selection] = await Promise.all([
    loadMarketTrades(details.market),
    loadMarketHistory(details, now),
    loadRelatedMarkets(details.market),
    searchParams,
  ]);
  return (
    <MarketDetail
      key={details.market}
      initial={details}
      trades={trades}
      history={history}
      related={related}
      initialToken={selection.outcome}
      openTrade={selection.trade === 'buy'}
      lens={lens}
      deployment={tradeDeployment}
      now={now}
    />
  );
}
