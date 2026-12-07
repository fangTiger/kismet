'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  CircleHelp,
  Clock3,
  Gavel,
  History,
  Layers3,
} from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import type { ReadResponse } from 'kismet-api';
import type { Address } from 'viem';
import { Link } from '../../i18n/navigation';
import {
  formatDate,
  formatOt,
  formatPrice,
  formatProbability,
  formatRelativeTime,
  formatUsdc,
  formatTickOt,
} from '../../lib/format';
import {
  arcscan,
  externalEvidence,
  marketTitle,
  outcomeName,
  outcomeResult,
  isSettled,
  withImpliedProbabilities,
  type MarketDetails,
} from '../../lib/market-data';
import { readCurveTick, readMarketSnapshot } from '../../lib/market-rpc';
import type { TradeDeployment } from '../../lib/trade/chain';
import { readApi } from '../../lib/read-api';
import { CategoryIcon, useCategoryLabel } from './category';
import { Countdown, MarketClock, useMarketTime } from './clock';
import { PriceChart } from './price-chart';
import { StatusBadge } from './status-badge';
import { TradePanel } from './trade-panel';
import { TimeoutNotice } from './timeout-notice';

export type DetailProps = {
  initial: MarketDetails;
  trades: ReadResponse<'marketTrades'>;
  history?: ReadResponse<'priceHistory'>;
  lens: Address;
  deployment?: TradeDeployment;
  now: number;
};

function MarketOutcomes({
  market,
  lens,
}: {
  market: MarketDetails;
  lens: Address;
}) {
  const t = useTranslations('Markets');
  const d = useTranslations('Detail');
  const s = useTranslations('Status');
  const locale = useLocale();
  const snapshot = useQuery({
    queryKey: ['market-snapshot', lens, market.market],
    queryFn: () => readMarketSnapshot(market.market, lens),
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
  const settled = isSettled(market.status);
  const live = snapshot.data;
  const quotes = new Map(
    live
      ? withImpliedProbabilities(live.outcomes).map((outcome) => [
          outcome.tokenId,
          outcome,
        ])
      : [],
  );
  const useLive =
    live && market.outcomes.every(({ tokenId }) => quotes.has(tokenId));
  const source = useLive
    ? s(snapshot.isError ? 'lastChain' : 'live')
    : s('indexed');

  return (
    <section
      className="surface detail-section"
      aria-labelledby="outcomes-title"
    >
      <div className="section-heading">
        <h2 id="outcomes-title">
          <Layers3 aria-hidden="true" className="size-5" />
          {d('outcomes')}
        </h2>
        <span
          className="source-label"
          data-live={Boolean(useLive) && !snapshot.isError}
        >
          {source}
        </span>
      </div>
      {snapshot.isError ? (
        <p className="small-copy" role="status">
          {s('rpcFailed')}
        </p>
      ) : null}
      {market.outcomes.length > 0 ? (
        <table className="outcome-table">
          <thead>
            <tr>
              <th scope="col">{d('outcomes')}</th>
              <th scope="col">{t(settled ? 'result' : 'probability')}</th>
              <th scope="col">{t('price')}</th>
              <th scope="col">{d('supply')}</th>
            </tr>
          </thead>
          <tbody>
            {market.outcomes.map((outcome) => {
              const quote =
                (useLive ? quotes.get(outcome.tokenId) : undefined) ?? outcome;
              const result = outcomeResult(market.status, outcome.tokenId, market.resolution.answer);
              return (
                <tr key={outcome.tokenId} data-result={result}>
                  <th scope="row">
                    {outcomeName(outcome, locale)}
                    {result && <small className="result-label">{t(result)}</small>}
                  </th>
                  <td className="outcome-probability">
                    {settled ? t('settled') : formatProbability(quote.impliedProbability, locale)}
                  </td>
                  <td className="outcome-price" title={`${formatOt(quote.price, locale)} USDC`}>
                    {formatPrice(quote.price, locale)} <small>USDC</small>
                  </td>
                  <td>
                    {formatOt(quote.supply, locale)} <small>OT</small>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="small-copy">{t('noOutcomes')}</p>
      )}
      {!settled && <p className="probability-note detail-note">
        <CircleHelp aria-hidden="true" className="size-4 shrink-0" />
        {t('probabilityHelp')}
      </p>}
    </section>
  );
}

function MarketResolution({ market }: { market: MarketDetails }) {
  const t = useTranslations('Detail');
  const locale = useLocale();
  const now = useMarketTime();
  const { status, resolution, outcomes } = market;
  if (!['resolved', 'finalised', 'timeout'].includes(status)) return null;

  const evidence = externalEvidence(resolution.evidenceUri);
  const winners = outcomes.filter(({ tokenId }) =>
    outcomeResult(status, tokenId, resolution.answer),
  );
  const inDisputeWindow =
    status === 'resolved' && resolution.disputeWindowEndsAt;

  return (
    <section
      className="surface detail-section resolution-panel"
      aria-labelledby="resolution-title"
    >
      <div className="section-heading">
        <h2 id="resolution-title">
          <Gavel aria-hidden="true" className="size-5" />
          {t('resolution')}
        </h2>
        <StatusBadge status={status} />
      </div>
      {status === 'timeout' ? (
        <p>{t('timeout')}</p>
      ) : (
        <>
          {winners.length > 0 ? (
            <div className="resolution-answer">
              <strong>{t(status === 'resolved' ? 'provisional' : 'answer')}</strong>
              {winners.map((outcome) => (
                <span key={outcome.tokenId}>
                  {status !== 'resolved' && <CheckCircle2 aria-hidden="true" className="size-4" />}
                  {outcomeName(outcome, locale)}
                </span>
              ))}
            </div>
          ) : null}
          {evidence ? (
            <a
              className="text-link"
              href={evidence}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('evidence')}
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </a>
          ) : null}
        </>
      )}
      {resolution.resolvedAt && status !== 'timeout' ? (
        <p className="small-copy">
          {t('resolvedAt')} · {formatDate(resolution.resolvedAt, locale)} UTC
        </p>
      ) : null}
      {inDisputeWindow &&
        (Number(inDisputeWindow) > now ? (
          <p className="dispute-time">
            <Clock3 aria-hidden="true" className="size-4" />
            {t('disputeEnds')}{' '}
            <strong>
              <Countdown target={inDisputeWindow} />
            </strong>
          </p>
        ) : (
          <p className="small-copy">{t('disputeEnded')}</p>
        ))}
      {resolution.finalisedAt ? (
        <p className="small-copy">
          {t('finalisedAt')} · {formatDate(resolution.finalisedAt, locale)} UTC
        </p>
      ) : null}
    </section>
  );
}

function RecentTrades({
  market,
  initial,
  now,
}: {
  market: MarketDetails;
  initial: ReadResponse<'marketTrades'>;
  now: number;
}) {
  const t = useTranslations('Detail');
  const locale = useLocale();
  const clock = useMarketTime();
  const { data } = useQuery({
    queryKey: ['market-trades', market.market],
    queryFn: ({ signal }) =>
      readApi('marketTrades', {
        params: { market: market.market },
        query: { limit: '8' },
        signal,
      }),
    initialData: initial,
    initialDataUpdatedAt: now * 1000,
    refetchInterval: 60_000,
  });
  const { data: tick } = useQuery({
    queryKey: ['curve-tick', market.curve],
    queryFn: () => readCurveTick(market.curve),
    staleTime: Infinity,
    enabled: data.items.length > 0,
  });
  const outcomes = new Map(
    market.outcomes.map((outcome) => [
      outcome.tokenId,
      outcomeName(outcome, locale),
    ]),
  );

  return (
    <section className="surface detail-section" aria-labelledby="trades-title">
      <div className="section-heading">
        <h2 id="trades-title">
          <History aria-hidden="true" className="size-5" />
          {t('trades')}
        </h2>
      </div>
      {data.items.length > 0 ? (
        <ul className="recent-trades">
          {data.items.map((trade) => (
            <li key={`${trade.txHash}-${trade.logIndex}`}>
              <a
                href={`${arcscan}/tx/${trade.txHash}`}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t('tx', { hash: trade.txHash })}
              >
                <span>
                  <strong data-side={trade.side}>{t(trade.side)}</strong>{' '}
                  {outcomes.get(trade.tokenId) ?? trade.tokenId}
                </span>
                <span className="trade-value">
                  {tick ? formatTickOt(trade.otAmount, tick, locale) : formatOt(trade.otAmount, locale)} OT
                </span>
                <span className="trade-value">{formatUsdc(trade.collateralAmount, locale)} USDC</span>
                <span className="small-copy trade-address" title={trade.user}>
                  {trade.user.slice(0, 6)}…{trade.user.slice(-4)}
                </span>
                <time className="small-copy" dateTime={new Date(Number(trade.blockTimestamp) * 1000).toISOString()} title={`${formatDate(trade.blockTimestamp, locale)} UTC`}>
                  {formatRelativeTime(trade.blockTimestamp, clock, locale)}
                </time>
                <ArrowUpRight aria-hidden="true" className="size-4" />
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="small-copy">{t('noTrades')}</p>
      )}
    </section>
  );
}

function MarketDetailBody({ initial, lens, trades, history, deployment, now }: DetailProps) {
  const t = useTranslations('Markets');
  const d = useTranslations('Detail');
  const locale = useLocale();
  const category = useCategoryLabel();
  const clock = useMarketTime();
  const { data: market } = useQuery({
    queryKey: ['market-detail', initial.market],
    queryFn: ({ signal }) =>
      readApi('marketDetails', { params: { market: initial.market }, signal }),
    initialData: initial,
    initialDataUpdatedAt: now * 1000,
    refetchInterval: 60_000,
  });
  // 索引尚未刷新时也按市场时间关闭交易入口。
  const status =
    market.status === 'trading' || market.status === 'upcoming'
      ? clock >= Number(market.timestampEnd)
        ? 'closed'
        : clock >= Number(market.timestampStart)
          ? 'trading'
          : 'upcoming'
      : market.status;

  return (
    <>
      <Link href="/" className="back-link">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t('back')}
      </Link>
      <header className="detail-header">
        <div className="detail-heading">
          <span className="category-medallion">
            <CategoryIcon category={market.category} className="size-6" />
          </span>
          <div>
            <div className="detail-kicker">
              <span>{category(market.category)}</span>
              <StatusBadge status={status} />
            </div>
            <h1>{marketTitle(market, locale)}</h1>
          </div>
        </div>
        <dl className="detail-metrics">
          <div>
            <dt>{t('pool')}</dt>
            <dd>
              {formatUsdc(market.pool, locale)} <small>USDC</small>
            </dd>
          </div>
          <div>
            <dt>{t('volume')}</dt>
            <dd>
              {formatUsdc(market.volume24h, locale)} <small>USDC</small>
            </dd>
          </div>
          <div>
            <dt>{d('opens')}</dt>
            <dd>
              {formatDate(market.timestampStart, locale)}{' '}
              <small>{d('utc')}</small>
            </dd>
          </div>
          <div>
            <dt>{d('closes')}</dt>
            <dd>
              {formatDate(market.timestampEnd, locale)}{' '}
              <small>{d('utc')}</small>
            </dd>
          </div>
        </dl>
      </header>
      <div className="detail-grid">
        <div className="detail-main">
          <MarketOutcomes market={market} lens={lens} />
          <PriceChart market={market} initial={history} now={now} />
          <MarketResolution market={market} />
          {status === 'closed' && <section className="surface detail-section"><TimeoutNotice timestampEnd={market.timestampEnd} /></section>}
          <section
            className="surface detail-section rules-panel"
            aria-labelledby="rules-title"
          >
            <div className="section-heading">
              <h2 id="rules-title">
                <BookOpen aria-hidden="true" className="size-5" />
                {d('rules')}
              </h2>
            </div>
            <p>{market.rules || d('ruleTiming')}</p>
            {market.evidenceRequirements ? (
              <div>
                <h3>{d('evidenceRequirements')}</h3>
                <p>{market.evidenceRequirements}</p>
              </div>
            ) : null}
          </section>
          <RecentTrades market={market} initial={trades} now={now} />
        </div>
        <div className="detail-sidebar">
          <TradePanel status={status} market={market} deployment={deployment} />
          <section
            className="surface detail-section contract-panel"
            aria-labelledby="contract-title"
          >
            <h2 id="contract-title">{d('contract')}</h2>
            <code>{market.market}</code>
            <a
              className="text-link"
              href={`${arcscan}/address/${market.market}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              {d('explorer')}
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </a>
          </section>
        </div>
      </div>
    </>
  );
}

export function MarketDetail(props: DetailProps) {
  return (
    <MarketClock now={props.now}>
      <MarketDetailBody {...props} />
    </MarketClock>
  );
}
