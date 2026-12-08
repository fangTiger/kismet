'use client';

import { Pnl } from './pnl';
import { pnlReturn } from '../../lib/pnl';

import { useQueries, useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { Link } from '../../i18n/navigation';
import { formatOt, formatUsdc } from '../../lib/format';
import { marketTitle, outcomeName } from '../../lib/market-data';
import {
  readLivePosition,
  valueLivePosition,
} from '../../lib/portfolio/positions';
import { readApi } from '../../lib/read-api';
import { StatusBadge } from '../market/status-badge';
import { Button } from '../ui/button';
import { QueryState } from './query-state';
import { TransactionStatus } from './transaction-status';
import type {
  PortfolioDeployment,
  PortfolioTransactions,
} from './use-portfolio-transactions';

export function Positions({
  account,
  deployment,
  tx,
  wrongChain,
}: {
  account: Address;
  deployment: PortfolioDeployment;
  tx: PortfolioTransactions;
  wrongChain: boolean;
}) {
  const t = useTranslations('Portfolio');
  const locale = useLocale();
  const index = useQuery({
    queryKey: ['portfolio-index', account],
    queryFn: async ({ signal }) => {
      const [holdings, claimable] = await Promise.all([
        readApi('userHoldings', { params: { address: account }, signal }),
        readApi('userClaimable', { params: { address: account }, signal }),
      ]);
      return { holdings, claimable };
    },
    refetchInterval: 30_000,
  });

  const sources = new Map<Address, string>();
  for (const row of [
    ...(index.data?.holdings ?? []),
    ...(index.data?.claimable ?? []),
  ])
    sources.set(row.market, row.title);
  const markets = [...sources.keys()];
  const marketMetadata = useQueries({
    queries: markets.map((market) => ({
      queryKey: ['market-detail', market],
      queryFn: ({ signal }) =>
        readApi('marketDetails', { params: { market }, signal }),
    })),
  });
  const snapshots = useQueries({
    queries: markets.map((market) => ({
      queryKey: ['portfolio-position', account, market],
      queryFn: async () => {
        const position = await readLivePosition(
          market,
          deployment.lens,
          account,
          tx.minBlock.current,
        );
        const values = await valueLivePosition(position);
        return { ...position, values };
      },
      refetchInterval: 30_000,
    })),
  });
  const costs = new Map(
    index.data?.holdings.map((row) => [`${row.market}/${row.tokenId}`, row]),
  );
  const result = markets.map((market, i) => {
    const metadata = marketMetadata[i]?.data;
    return {
      market,
      metadata,
      title: metadata ? marketTitle(metadata, locale) : sources.get(market),
      value: snapshots[i]?.data,
      settling: Boolean(
        tx.claimed[market] &&
        (snapshots[i]?.data?.blockNumber ?? 0n) < tx.claimed[market]!.block,
      ),
    };
  });
  const holdings = result.flatMap(
    ({ market, title, metadata, value, settling }) =>
      value?.values
        .filter(({ worthless }) => !settling || worthless)
        .map(({ tokenId, balance, worthless, estimatedValue }) => {
          const indexed = costs.get(`${market}/${tokenId}`);
          const indexedCost =
            indexed && BigInt(indexed.amount) === balance
              ? BigInt(indexed.cost)
              : undefined;
          const unrealizedPnl =
            indexedCost === undefined
              ? undefined
              : estimatedValue - indexedCost;
          const outcome = metadata?.outcomes.find(
            (row) => BigInt(row.tokenId) === tokenId,
          );
          return {
            market,
            title,
            status: value.status,
            tokenId,
            balance,
            worthless,
            estimatedValue,
            averageCost:
              indexedCost === undefined ? undefined : indexed?.averageCost,
            unrealizedPnl,
            unrealizedReturn:
              unrealizedPnl === undefined || indexedCost === undefined
                ? null
                : pnlReturn(unrealizedPnl, indexedCost),
            label: outcome
              ? outcomeName(outcome, locale)
              : (indexed?.name ?? tokenId.toString()),
          };
        }) ?? [],
  );
  const claimRows = result.filter(({ market, value }) =>
    Boolean(
      value?.plan?.outcomes.length ||
      tx.activities[market] ||
      tx.claimed[market],
    ),
  );
  for (const [market, confirmation] of Object.entries(tx.claimed)) {
    if (!sources.has(market as Address) && confirmation.kind === 'claim')
      claimRows.push({
        market: market as Address,
        title: market,
        metadata: undefined,
        value: undefined,
        settling: false,
      });
  }

  const error = index.isError || snapshots.some((query) => query.isError);
  const loading = index.isPending || snapshots.some((query) => query.isPending);
  function retry() {
    void index.refetch();
    snapshots
      .filter((query) => query.isError)
      .forEach((query) => void query.refetch());
  }

  return (
    <>
      <section
        className="surface detail-section portfolio-section"
        id="holdings"
        aria-labelledby="holdings-title"
      >
        <div className="section-heading">
          <h2 id="holdings-title">{t('holdings')}</h2>
          <span className="source-label" data-live={!error && !loading}>
            {t('chainBalances')}
          </span>
        </div>
        {(error || !holdings.length) && (
          <QueryState
            error={error}
            loading={loading}
            empty={t('noHoldings')}
            retry={retry}
          />
        )}
        {holdings.length > 0 && (
          <div className="portfolio-table-wrap">
            <table className="portfolio-table">
              <thead>
                <tr>
                  <th scope="col">{t('market')}</th>
                  <th scope="col">{t('outcome')}</th>
                  <th scope="col">{t('quantity')}</th>
                  <th scope="col">{t('averageCost')}</th>
                  <th scope="col" title={t('markValueHint')}>
                    {t('estimatedValue')}
                  </th>
                  <th scope="col">{t('unrealizedPnl')}</th>
                </tr>
              </thead>
              <tbody>
                {holdings.map((row) => (
                  <tr key={`${row.market}/${row.tokenId}`}>
                    <th scope="row">
                      <Link
                        className="text-link"
                        href={`/markets/${row.market}`}
                      >
                        {row.title}
                      </Link>
                      <div>
                        <StatusBadge status={row.status} />
                      </div>
                    </th>
                    <td>
                      {row.label}
                      {row.worthless && <small>{t('worthless')}</small>}
                    </td>
                    <td>{formatOt(row.balance, locale)} OT</td>
                    <td>
                      {row.averageCost === undefined
                        ? '—'
                        : `${formatUsdc(row.averageCost, locale)} USDC`}
                    </td>
                    <td>{formatUsdc(row.estimatedValue, locale)} USDC</td>
                    <td>
                      <Pnl
                        value={row.unrealizedPnl}
                        percent={row.unrealizedReturn}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section
        className="surface detail-section portfolio-section"
        id="claims"
        aria-labelledby="claims-title"
      >
        <div className="section-heading">
          <h2 id="claims-title">{t('claims')}</h2>
        </div>
        {!claimRows.length && (
          <QueryState
            error={error}
            loading={loading}
            empty={t('noClaims')}
            retry={retry}
          />
        )}
        {claimRows.length > 0 && (
          <ul className="portfolio-list">
            {claimRows.map(({ market, title, value, metadata, settling }) => (
              <li key={market} data-claim-market={market}>
                <div className="portfolio-row">
                  <div>
                    <Link className="text-link" href={`/markets/${market}`}>
                      {title}
                    </Link>
                    {value && (
                      <div>
                        <StatusBadge status={value.status} />
                      </div>
                    )}
                  </div>
                  {value?.plan?.outcomes.length && !settling ? (
                    <Button
                      disabled={wrongChain || tx.busy || Boolean(tx.pending)}
                      onClick={() => void tx.claim(market)}
                    >
                      {t('claim')}
                    </Button>
                  ) : null}
                </div>
                {value?.plan?.outcomes.length && !settling ? (
                  <>
                    <p>
                      {t('estimatedPayout', {
                        amount: formatUsdc(value.plan.estimatedPayout, locale),
                      })}
                    </p>
                    <ul className="small-copy">
                      {value.plan.outcomes.map(({ tokenId, balance }) => {
                        const outcome = metadata?.outcomes.find(
                          (row) => BigInt(row.tokenId) === tokenId,
                        );
                        const label = outcome
                          ? outcomeName(outcome, locale)
                          : (costs.get(`${market}/${tokenId}`)?.name ??
                            tokenId.toString());
                        return (
                          <li key={tokenId.toString()}>
                            {label} · {formatOt(balance, locale)} OT
                          </li>
                        );
                      })}
                    </ul>
                    <p className="small-copy">
                      {t(
                        value.status === 'timeout'
                          ? 'timeoutClaim'
                          : 'claimHelp',
                      )}
                    </p>
                  </>
                ) : null}
                <TransactionStatus
                  activity={tx.activities[market]}
                  approvalOnly={!tx.claimed[market]}
                />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
