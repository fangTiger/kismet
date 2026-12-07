'use client';

import { useQueries, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { Address } from 'viem';
import { Link } from '../../i18n/navigation';
import { formatDate, formatOt, formatUsdc } from '../../lib/format';
import { marketTitle, outcomeName } from '../../lib/market-data';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';
import { QueryState } from './query-state';
import { ReceiptLink } from './transaction-status';

export function TradeHistory({ account }: { account: Address }) {
  const t = useTranslations('Portfolio');
  const detail = useTranslations('Detail');
  const locale = useLocale();
  const [pages, setPages] = useState<(string | undefined)[]>([undefined]);
  const cursor = pages.at(-1);
  const trades = useQuery({
    queryKey: ['portfolio-trades', account, cursor],
    queryFn: ({ signal }) =>
      readApi('userTrades', {
        params: { address: account },
        query: { cursor, limit: '15' },
        signal,
      }),
  });
  const marketIds = [
    ...new Set(trades.data?.items.map(({ market }) => market)),
  ];
  const marketQueries = useQueries({
    queries: marketIds.map((market) => ({
      queryKey: ['market-detail', market],
      queryFn: ({ signal }) =>
        readApi('marketDetails', { params: { market }, signal }),
    })),
  });
  const markets = new Map(
    marketIds.map((market, i) => [market, marketQueries[i]?.data]),
  );

  return (
    <section
      className="surface detail-section portfolio-section"
      id="history"
      aria-labelledby="portfolio-history-title"
    >
      <div className="section-heading">
        <h2 id="portfolio-history-title">{t('history')}</h2>
      </div>
      {trades.isError || !trades.data?.items.length ? (
        <QueryState
          error={trades.isError}
          loading={trades.isPending}
          empty={t('noTrades')}
          retry={trades.refetch}
        />
      ) : (
        <div className="portfolio-table-wrap">
          <table className="portfolio-table">
            <thead>
              <tr>
                <th scope="col">{t('time')}</th>
                <th scope="col">{t('market')}</th>
                <th scope="col">{t('outcome')}</th>
                <th scope="col">{t('side')}</th>
                <th scope="col">{t('quantity')}</th>
                <th scope="col">{t('amount')}</th>
                <th scope="col">{t('fees')}</th>
                <th scope="col">{t('transaction')}</th>
              </tr>
            </thead>
            <tbody>
              {trades.data.items.map((trade) => {
                const market = markets.get(trade.market);
                const outcome = market?.outcomes.find(
                  ({ tokenId }) => tokenId === trade.tokenId,
                );
                const fees =
                  BigInt(trade.protocolFee) + BigInt(trade.integratorFee);
                return (
                  <tr key={`${trade.txHash}/${trade.logIndex}`}>
                    <td>
                      <time
                        dateTime={new Date(
                          Number(trade.blockTimestamp) * 1000,
                        ).toISOString()}
                      >
                        {formatDate(trade.blockTimestamp, locale)} UTC
                      </time>
                    </td>
                    <th scope="row">
                      <Link
                        className="text-link"
                        href={`/markets/${trade.market}`}
                      >
                        {market
                          ? marketTitle(market, locale)
                          : `${trade.market.slice(0, 6)}…${trade.market.slice(-4)}`}
                      </Link>
                    </th>
                    <td>
                      {outcome ? outcomeName(outcome, locale) : trade.tokenId}
                    </td>
                    <td>{detail(trade.side)}</td>
                    <td>{formatOt(trade.otAmount, locale)} OT</td>
                    <td>{formatUsdc(trade.collateralAmount, locale)} USDC</td>
                    <td>{formatUsdc(fees, locale)} USDC</td>
                    <td>
                      <ReceiptLink hash={trade.txHash} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {(pages.length > 1 || trades.data?.nextCursor) && (
        <div className="portfolio-pagination">
          <Button
            variant="outline"
            disabled={pages.length === 1}
            onClick={() => setPages((prior) => prior.slice(0, -1))}
          >
            {t('previous')}
          </Button>
          <span>{t('page', { page: pages.length })}</span>
          <Button
            variant="outline"
            disabled={!trades.data?.nextCursor}
            onClick={() => setPages([...pages, trades.data!.nextCursor!])}
          >
            {t('next')}
          </Button>
        </div>
      )}
    </section>
  );
}
