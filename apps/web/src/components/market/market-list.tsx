'use client';

import { useInfiniteQuery } from '@tanstack/react-query';
import {
  ArrowUpRight,
  CircleHelp,
  Clock3,
  Layers3,
  RotateCw,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import { Link } from '../../i18n/navigation';
import { formatOt, formatPrice, formatProbability, formatUsdc } from '../../lib/format';
import {
  initialMarketQuery,
  marketSorts,
  marketStatuses,
  marketTitle,
  outcomeName,
  outcomeResult,
  isSettled,
  type MarketSummary,
} from '../../lib/market-data';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { CategoryIcon, useCategoryLabel } from './category';
import { Countdown, MarketClock, useMarketTime } from './clock';
import { MarketSkeleton } from './market-skeleton';
import { StatusBadge } from './status-badge';
import { TimeoutNotice } from './timeout-notice';

function MarketCard({ market }: { market: MarketSummary }) {
  const t = useTranslations('Markets');
  const locale = useLocale();
  const categoryLabel = useCategoryLabel();
  const title = marketTitle(market, locale);
  const now = useMarketTime();
  const { outcomes } = market;
  const status = (market.status === 'trading' || market.status === 'upcoming') && now >= Number(market.timestampEnd)
    ? 'closed' : market.status;
  const settled = isSettled(status);

  return (
    <article className="surface market-card">
      <div className="card-top">
        <span className="category-medallion">
          <CategoryIcon category={market.category} className="size-5" />
        </span>
        <span className="category-label">{categoryLabel(market.category)}</span>
        <StatusBadge status={status} />
      </div>
      <h2 className="card-title">
        <Link href={`/markets/${market.market}`} className="card-link">
          {title}
          <ArrowUpRight
            aria-hidden="true"
            className="size-4 shrink-0 text-muted"
          />
        </Link>
      </h2>
      {outcomes.length > 0 ? (
        <div className="card-outcomes">
          {outcomes.map((outcome) => {
            const result = outcomeResult(status, outcome.tokenId, market.answer);
            return (
              <div className="card-outcome" data-result={result} key={outcome.tokenId}>
                <span className="outcome-name">
                  {outcomeName(outcome, locale)}
                  {result && <small className="result-label">{t(result)}</small>}
                </span>
                <span className="outcome-price" title={`${formatOt(outcome.price, locale)} USDC`}>
                  {formatPrice(outcome.price, locale)} USDC
                </span>
                {settled ? (
                  <span className="small-copy">{t('settled')}</span>
                ) : (
                  <>
                    <strong className="outcome-probability">
                      {formatProbability(outcome.impliedProbability, locale)}
                    </strong>
                    <span className="probability-track" aria-hidden="true">
                      <span style={{ width: formatProbability(outcome.impliedProbability, 'en') }} />
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="small-copy card-outcomes">{t('noOutcomes')}</p>
      )}
      <dl className="card-stats">
        <div>
          <dt>{t('volume')}</dt>
          <dd>{formatUsdc(market.volume24h, locale)} USDC</dd>
        </div>
        <div>
          <dt>{t('pool')}</dt>
          <dd>
            {market.pool === undefined
              ? '—'
              : `${formatUsdc(market.pool, locale)} USDC`}
          </dd>
        </div>
        <div className="card-time">
          <Clock3 aria-hidden="true" className="size-3.5 shrink-0" />
          {status === 'upcoming' ? (
            <>
              <dt>{t('opensIn')}</dt>
              <dd>
                <Countdown target={market.timestampStart} />
              </dd>
            </>
          ) : status === 'trading' ? (
            <>
              <dt>{t('closesIn')}</dt>
              <dd>
                <Countdown target={market.timestampEnd} />
              </dd>
            </>
          ) : (
            <dt>{t('ended')}</dt>
          )}
        </div>
      </dl>
      {status === 'closed' && <TimeoutNotice timestampEnd={market.timestampEnd} />}
      {status === 'timeout' && <p className="small-copy timeout-notice">{t('allWin')}</p>}
    </article>
  );
}

export function MarketList({
  initial,
  now,
}: {
  initial: ReadResponse<'marketList'>;
  now: number;
}) {
  const t = useTranslations('Markets');
  const statusLabel = useTranslations('Status');
  const categoryLabel = useCategoryLabel();
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState<ReadQuery<'marketList'>['status']>();
  const [sort, setSort] = useState<ReadQuery<'marketList'>['sort']>(
    initialMarketQuery.sort,
  );
  const defaultFilters =
    !category && !status && sort === initialMarketQuery.sort;
  const feed = useInfiniteQuery({
    queryKey: ['markets', category, status, sort],
    queryFn: ({ pageParam, signal }) =>
      readApi('marketList', {
        query: {
          limit: initialMarketQuery.limit,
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
  const marketItems = feed.data?.pages.flatMap(({ items }) => items) ?? [];
  const categories = feed.data?.pages[0]?.categories ??
    initial.categories ?? [
      ...new Set(
        initial.items.flatMap((market) =>
          market.category ? [market.category] : [],
        ),
      ),
    ];
  const reset = () => {
    setCategory('');
    setStatus(undefined);
    setSort(initialMarketQuery.sort);
  };

  return (
    <>
      <div className="market-toolbar">
        <div
          className="category-tabs"
          role="group"
          aria-label={t('categories')}
        >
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
              key={item}
              className="category-tab"
              aria-pressed={category === item}
              onClick={() => setCategory(item)}
            >
              <CategoryIcon category={item} className="size-4" />
              {categoryLabel(item)}
            </button>
          ))}
        </div>
        <div className="market-filters">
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
          <Select
            aria-label={t('sort')}
            value={sort}
            onChange={(event) => setSort(event.target.value as typeof sort)}
          >
            {marketSorts.map((value) => (
              <option key={value} value={value}>
                {t(value)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="probability-note">
        <CircleHelp aria-hidden="true" className="size-4 shrink-0" />
        <span>
          <strong>{t('probability')}</strong> · {t('probabilityHelp')}
        </span>
      </p>
      {feed.isPending ? <MarketSkeleton label={t('loading')} /> : null}
      {marketItems.length ? (
        <MarketClock now={now}>
          <div className="market-grid">
            {marketItems.map((market) => (
              <MarketCard key={market.market} market={market} />
            ))}
          </div>
        </MarketClock>
      ) : null}
      {feed.isSuccess && marketItems.length === 0 ? (
        <div className="surface empty-state">
          <Layers3 aria-hidden="true" className="empty-icon" />
          <p>{t('empty')}</p>
          {!defaultFilters ? (
            <Button variant="outline" onClick={reset}>
              {t('reset')}
            </Button>
          ) : null}
        </div>
      ) : null}
      {feed.isError ? (
        <div className="list-action" role="status">
          <p>{t('loadError')}</p>
          <Button
            variant="outline"
            onClick={() =>
              void (feed.isFetchNextPageError
                ? feed.fetchNextPage()
                : feed.refetch())
            }
          >
            <RotateCw aria-hidden="true" className="size-4" />
            {t('retry')}
          </Button>
        </div>
      ) : feed.hasNextPage ? (
        <div className="list-action">
          <Button
            variant="outline"
            onClick={() => void feed.fetchNextPage()}
            disabled={feed.isFetching}
          >
            {feed.isFetchingNextPage ? t('loading') : t('loadMore')}
          </Button>
        </div>
      ) : null}
    </>
  );
}
