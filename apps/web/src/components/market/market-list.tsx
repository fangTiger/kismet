'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, Flame, Layers3, RotateCw } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import { Link } from '../../i18n/navigation';
import { formatMarketMoney, formatMultiple } from '../../lib/format';
import {
  initialMarketQuery,
  marketSorts,
  marketStatuses,
  marketTitle,
  outcomeName,
  outcomeResult,
  type MarketSummary,
} from '../../lib/market-data';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { useCategoryLabel } from './category';
import { MarketClock, useMarketTime } from './clock';
import { MarketHero } from './market-hero';
import { MarketSkeleton } from './market-skeleton';
import { Change24h, MarketIcon, TimeRing } from './market-visuals';
import { StatusBadge } from './status-badge';
import { TimeoutNotice } from './timeout-notice';

const byCap = (a: { marketCap: string }, b: { marketCap: string }) =>
  Number(BigInt(b.marketCap) - BigInt(a.marketCap));

function MarketCard({ market }: { market: MarketSummary }) {
  const t = useTranslations('Markets');
  const locale = useLocale();
  const title = marketTitle(market, locale);
  const now = useMarketTime();
  const status =
    (market.status === 'trading' || market.status === 'upcoming') &&
    now >= Number(market.timestampEnd)
      ? 'closed'
      : market.status;
  const outcomes = [...market.outcomes]
    .sort(
      (a, b) =>
        Number(Boolean(outcomeResult(status, b.tokenId, market.answer))) -
          Number(Boolean(outcomeResult(status, a.tokenId, market.answer))) ||
        byCap(a, b),
    )
    .slice(0, 3);

  return (
    <article className="surface market-card terminal-card">
      <Link
        href={`/markets/${market.market}`}
        className="terminal-card-link"
        aria-label={title}
      >
        <header className="market-card-heading">
          <MarketIcon title={title} uri={market.imageUri} category={market.category} />
          <h3>{title}</h3>
          {status !== 'trading' && <StatusBadge status={status} />}
        </header>
        <div className="market-card-columns">
          <span>{t('outcomeLabel')}</span>
          <span>{t('marketCap')}</span>
        </div>
        <div className="market-card-results">
          {outcomes.map((outcome) => {
            const result = outcomeResult(status, outcome.tokenId, market.answer);
            return (
              <div
                className="market-result"
                data-result={result}
                key={outcome.tokenId}
              >
                <div>
                  <strong className="outcome-name">
                    {outcomeName(outcome, locale)}
                  </strong>
                  <small title={t('multipleHint')}>
                    {t('multiple')}{' '}
                    {formatMultiple(outcome.potentialMultiple, locale)}
                  </small>
                  {result && <small className="result-label">{t(result)}</small>}
                </div>
                <div>
                  <strong>{formatMarketMoney(outcome.marketCap, locale)}</strong>
                  <Change24h value={outcome.change24h} />
                </div>
              </div>
            );
          })}
          {!outcomes.length && <p className="small-copy">{t('noOutcomes')}</p>}
        </div>
        <footer className="market-card-footer">
          <div>
            <span title={t('volume')}>
              <b>{t('volumeShort')}</b>{' '}
              {formatMarketMoney(market.volume24h, locale)}
            </span>
            <span title={t('totalCap')}>
              <b>{t('capShort')}</b>{' '}
              {formatMarketMoney(market.totalMarketCap, locale)}
            </span>
          </div>
          <TimeRing
            start={market.timestampStart}
            target={
              status === 'upcoming' ? market.timestampStart : market.timestampEnd
            }
            status={status}
          />
        </footer>
        {status === 'closed' && (
          <TimeoutNotice timestampEnd={market.timestampEnd} />
        )}
        {status === 'timeout' && (
          <p className="small-copy timeout-notice">{t('allWin')}</p>
        )}
      </Link>
    </article>
  );
}

function OutcomeFeed({
  items,
}: {
  items: ReadResponse<'marketOutcomes'>['items'];
}) {
  const locale = useLocale();
  const t = useTranslations('Markets');
  return (
    <div className="outcome-feed">
      {items.map(({ market, outcome }) => {
        const name = outcomeName(outcome, locale);
        const title = marketTitle(market, locale);
        const href = `/markets/${market.market}` as const;
        return (
          <article
            key={`${market.market}/${outcome.tokenId}`}
            className="surface outcome-feed-row"
          >
            <MarketIcon title={title} uri={market.imageUri} category={market.category} />
            <div className="outcome-feed-name">
              <strong>{name}</strong>
              <Link href={href}>{title}</Link>
            </div>
            <div className="outcome-feed-multiple">
              <small>{t('multiple')}</small>
              <strong>
                {formatMultiple(outcome.potentialMultiple, locale)}
              </strong>
            </div>
            <div>
              <small>{t('marketCap')}</small>
              <strong>{formatMarketMoney(outcome.marketCap, locale)}</strong>
            </div>
            <Change24h value={outcome.change24h} />
            {market.status === 'trading' && (
              <Link
                className="outcome-buy"
                href={{
                  pathname: href,
                  query: { outcome: outcome.tokenId, trade: 'buy' },
                }}
                aria-label={t('buyOutcome', { outcome: name })}
              >
                {t('buyOutcome', { outcome: name })} <ArrowRight size={14} />
              </Link>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function MarketList({
  initial,
  now,
  featured,
  query,
}: {
  initial: ReadResponse<'marketList'>;
  now: number;
  featured?: MarketSummary;
  query?: string;
}) {
  const t = useTranslations('Markets');
  const statusLabel = useTranslations('Status');
  const categoryLabel = useCategoryLabel();
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<ReadQuery<'marketList'>['status']>();
  const [sort, setSort] = useState<ReadQuery<'marketList'>['sort']>(
    initialMarketQuery.sort,
  );
  const [view, setView] = useState<'marketView' | 'outcomeView'>('marketView');
  const defaultFilters =
    !category && !status && sort === initialMarketQuery.sort;
  const feed = useInfiniteQuery({
    queryKey: ['markets', query, category, status, sort],
    enabled: view === 'marketView',
    queryFn: ({ pageParam, signal }) =>
      readApi('marketList', {
        query: {
          ...initialMarketQuery,
          q: query,
          category: category || undefined,
          status,
          sort,
          cursor: pageParam,
        },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    initialData: defaultFilters
      ? { pages: [initial], pageParams: [undefined] }
      : undefined,
    initialDataUpdatedAt: now * 1000,
  });
  const results = useInfiniteQuery({
    queryKey: ['market-outcomes', query, category, status],
    enabled: view === 'outcomeView',
    queryFn: ({ pageParam, signal }) =>
      readApi('marketOutcomes', {
        query: {
          q: query,
          category: category || undefined,
          status,
          cursor: pageParam,
        },
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
  });
  const active = view === 'outcomeView' ? results : feed;
  const outcomes = results.data?.pages.flatMap((page) => page.items) ?? [];
  const items = feed.data?.pages.flatMap((page) => page.items) ?? [];
  const categories = initial.categories ?? [
    ...new Set(
      initial.items.flatMap((market) =>
        market.category ? [market.category] : [],
      ),
    ),
  ];

  return (
    <div className="market-home">
      <div className="category-strip" role="group" aria-label={t('categories')}>
        <button
          type="button"
          className="category-tab"
          aria-pressed={!category}
          onClick={() => setCategory('')}
        >
          {t('all')}
        </button>
        {categories.map((item) => (
          <button
            type="button"
            className="category-tab"
            aria-pressed={category === item}
            key={item}
            onClick={() => setCategory(item)}
          >
            {categoryLabel(item)}
          </button>
        ))}
      </div>
      <MarketClock now={now}>
        <div className="market-home-content">
          <MarketHero featured={featured} />
          <div className="market-toolbar terminal-toolbar">
            <h2>
              <Flame size={22} aria-hidden="true" />{' '}
              {query ? `${t('trending')} · ${query}` : t('trending')}
            </h2>
            <div className="market-filters">
              <Select
                aria-label={t('sort')}
                value={sort}
                disabled={view === 'outcomeView'}
                onChange={(event) => setSort(event.target.value as typeof sort)}
              >
                {marketSorts.map((value) => (
                  <option key={value} value={value}>
                    {t(value)}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t('status')}
                value={status ?? ''}
                onChange={(event) =>
                  setStatus((event.target.value as typeof status) || undefined)
                }
              >
                <option value="">{t('allStatuses')}</option>
                {marketStatuses.map((value) => (
                  <option key={value} value={value}>
                    {statusLabel(value)}
                  </option>
                ))}
              </Select>
              <div className="view-toggle">
                {(['marketView', 'outcomeView'] as const).map((item) => (
                  <button
                    type="button"
                    key={item}
                    aria-pressed={view === item}
                    onClick={() => setView(item)}
                  >
                    {t(item)}
                  </button>
                ))}
              </div>
            </div>
          </div>
          {active.isPending && <MarketSkeleton label={t('loading')} />}
          {view === 'outcomeView'
            ? outcomes.length > 0 && <OutcomeFeed items={outcomes} />
            : items.length > 0 && (
                <div className="market-grid">
                  {items.map((market) => (
                    <MarketCard key={market.market} market={market} />
                  ))}
                </div>
              )}
          {active.isSuccess &&
            (view === 'outcomeView' ? outcomes.length : items.length) === 0 && (
              <div className="surface empty-state">
                <Layers3 aria-hidden="true" className="empty-icon" />
                <p>{t('empty')}</p>
                {!defaultFilters && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setCategory('');
                      setStatus(undefined);
                      setSort(initialMarketQuery.sort);
                    }}
                  >
                    {t('reset')}
                  </Button>
                )}
              </div>
            )}
          {active.isError ? (
            <div className="list-action" role="status">
              <p>{t('loadError')}</p>
              <Button
                variant="outline"
                onClick={() =>
                  void (active.isFetchNextPageError
                    ? active.fetchNextPage()
                    : active.refetch())
                }
              >
                <RotateCw aria-hidden="true" className="size-4" /> {t('retry')}
              </Button>
            </div>
          ) : (
            active.hasNextPage && (
              <div className="list-action">
                <Button
                  variant="outline"
                  disabled={active.isFetching}
                  onClick={() => void active.fetchNextPage()}
                >
                  {active.isFetchingNextPage ? t('loading') : t('loadMore')}
                </Button>
              </div>
            )
          )}
        </div>
      </MarketClock>
    </div>
  );
}
