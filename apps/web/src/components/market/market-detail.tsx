'use client';

import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Share2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import type { ReadResponse } from 'kismet-api';
import type { Address } from 'viem';
import { Link } from '../../i18n/navigation';
import {
  formatDate,
  formatMarketMoney,
  formatMultiple,
  formatOt,
  formatProbability,
} from '../../lib/format';
import {
  marketCap,
  marketShare,
  marketTitle,
  outcomeName,
  outcomeResult,
  potentialMultiple,
  withImpliedProbabilities,
  type MarketDetails,
} from '../../lib/market-data';
import { readMarketSnapshot } from '../../lib/market-rpc';
import type { TradeDeployment } from '../../lib/trade/chain';
import { readApi } from '../../lib/read-api';
import { useCategoryLabel } from './category';
import { MarketClock, useMarketTime } from './clock';
import { DetailTabs } from './detail-tabs';
import { MarketIcon, TimeRing } from './market-visuals';
import { outcomeColor, PriceChart } from './price-chart';
import { StatusBadge } from './status-badge';
import { TradePanel } from './trade-panel';

export type DetailProps = {
  initial: MarketDetails;
  trades: ReadResponse<'marketTrades'>;
  history?: ReadResponse<'priceHistory'>[];
  related?: ReadResponse<'relatedMarkets'>;
  lens: Address;
  deployment?: TradeDeployment;
  now: number;
  initialToken?: string;
  openTrade?: boolean;
};

function Outcomes({
  market,
  selected,
  onSelect,
  live,
  stale,
  busy,
}: {
  market: MarketDetails;
  selected: string;
  onSelect: (token: string) => void;
  live: boolean;
  stale: boolean;
  busy: boolean;
}) {
  const labels = useTranslations('Markets');
  const d = useTranslations('Detail');
  const s = useTranslations('Status');
  const locale = useLocale();
  const total = BigInt(market.totalMarketCap);
  return (
    <section
      className="surface detail-section terminal-outcomes"
      aria-labelledby="outcomes-title"
    >
      <div className="section-heading">
        <h2 id="outcomes-title">{d('outcomes')}</h2>
        <span className="source-label" data-live={live && !stale}>
          {s(live ? (stale ? 'lastChain' : 'live') : 'indexed')}
        </span>
      </div>
      {stale && (
        <p className="small-copy" role="status">
          {s('rpcFailed')}
        </p>
      )}
      {market.outcomes.length ? (
        <table className="outcome-table">
          <thead>
            <tr>
              <th scope="col">{labels('outcomeView')}</th>
              <th scope="col">{labels('marketCap')}</th>
            </tr>
          </thead>
          <tbody>
            {market.outcomes.map((outcome, index) => {
              const result = outcomeResult(
                market.status,
                outcome.tokenId,
                market.resolution.answer,
              );
              const name = outcomeName(outcome, locale);
              return (
                <tr
                  key={outcome.tokenId}
                  data-result={result}
                  data-selected={selected === outcome.tokenId}
                >
                  <th scope="row">
                    <button
                      type="button"
                      aria-pressed={selected === outcome.tokenId}
                      aria-label={name}
                      disabled={busy}
                      onClick={() => onSelect(outcome.tokenId)}
                    >
                      <i
                        style={{ backgroundColor: outcomeColor(index) }}
                        aria-hidden="true"
                      />
                      <span>
                        <strong>{name}</strong>
                        <small title={labels('multipleHint')}>
                          {labels('multiple')}{' '}
                          {formatMultiple(outcome.potentialMultiple, locale)}
                        </small>
                      </span>
                    </button>
                    {result && (
                      <small className="result-label">{labels(result)}</small>
                    )}
                  </th>
                  <td>
                    <strong>
                      {formatMarketMoney(outcome.marketCap, locale)}
                    </strong>
                    <small
                      className="outcome-secondary"
                      tabIndex={0}
                      title={d('winnerHelp', {
                        probability: formatProbability(
                          outcome.impliedProbability,
                          locale,
                        ),
                        supply: formatOt(outcome.supply, locale),
                        price: formatOt(outcome.price, locale),
                      })}
                    >
                      {formatProbability(
                        marketShare(BigInt(outcome.marketCap), total).toString(),
                        locale,
                      )}
                    </small>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="tab-empty">{labels('noOutcomes')}</p>
      )}
    </section>
  );
}

function TerminalHeader({ market }: { market: MarketDetails }) {
  const t = useTranslations('Markets');
  const d = useTranslations('Detail');
  const s = useTranslations('Status');
  const locale = useLocale();
  const now = useMarketTime();
  const category = useCategoryLabel();
  const title = marketTitle(market, locale);
  const [feedback, setFeedback] = useState<'copied' | 'shareFailed'>();
  const starts = market.status === 'upcoming';
  const dispute =
    market.status === 'resolved' ? market.resolution.disputeWindowEndsAt : null;
  const end = starts ? market.timestampStart : (dispute ?? market.timestampEnd);
  const timeline = `${d(starts ? 'opens' : dispute ? 'disputeDeadline' : 'closes')} · ${formatDate(end, locale)} UTC`;

  return (
    <header className="surface terminal-header">
      <div className="terminal-title">
        <MarketIcon title={title} uri={market.imageUri} />
        <div>
          <h1>{title}</h1>
          <p>
            {category(market.category)} · {d('operator')}
          </p>
        </div>
        <button
          type="button"
          className="icon-link"
          aria-label={d('share')}
          title={d('share')}
          onClick={() =>
            void navigator.clipboard.writeText(window.location.href).then(
              () => setFeedback('copied'),
              () => setFeedback('shareFailed'),
            )
          }
        >
          <Share2 size={15} />
        </button>
        {feedback && (
          <span className="sr-only" role="status">
            {d(feedback)}
          </span>
        )}
      </div>
      <dl className="terminal-metrics">
        <div>
          <dt>{t('totalCap')}</dt>
          <dd>{formatMarketMoney(market.totalMarketCap, locale)}</dd>
        </div>
        <div>
          <dt>{t('pool')}</dt>
          <dd>{formatMarketMoney(market.pool, locale)}</dd>
        </div>
        <div
          title={`${t('volume')} ${formatMarketMoney(market.volume24h, locale)}`}
        >
          <dt>{t('totalVolume')}</dt>
          <dd>{formatMarketMoney(market.volumeTotal, locale)}</dd>
        </div>
        <div className="terminal-phase" title={timeline}>
          <dt>{d('phase')}</dt>
          <dd>
            {dispute && Number(dispute) <= now ? (
              s('awaitingFinalisation')
            ) : (
              <StatusBadge status={market.status} />
            )}
          </dd>
        </div>
        <div title={timeline}>
          <dt>{d('remaining')}</dt>
          <dd>
            <TimeRing
              start={market.timestampStart}
              target={end}
              status={market.status}
            />
          </dd>
        </div>
      </dl>
    </header>
  );
}

function RelatedMarkets({
  market,
  initial,
}: {
  market: MarketDetails;
  initial?: ReadResponse<'relatedMarkets'>;
}) {
  const t = useTranslations('Detail');
  const m = useTranslations('Markets');
  const locale = useLocale();
  const query = useQuery({
    queryKey: ['market-related', market.market],
    queryFn: ({ signal }) =>
      readApi('relatedMarkets', { params: { market: market.market }, signal }),
    initialData: initial,
  });
  return (
    <aside className="surface related-markets" aria-labelledby="related-title">
      <h2 id="related-title">{t('related')}</h2>
      {query.data?.items.length ? (
        <ul>
          {query.data.items.map((item) => {
            const title = marketTitle(item, locale);
            return (
              <li key={item.market}>
                <Link href={`/markets/${item.market}`}>
                  <MarketIcon title={title} uri={item.imageUri} />
                  <span>{title}</span>
                  <ArrowUpRight size={14} aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="tab-empty">
          {query.isError
            ? m('loadError')
            : query.isPending
              ? m('loading')
              : t('noRelated')}
        </p>
      )}
    </aside>
  );
}

function MarketDetailBody({
  initial,
  lens,
  trades,
  history,
  deployment,
  related,
  now,
  initialToken,
  openTrade,
}: DetailProps) {
  const clock = useMarketTime();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState(
    initialToken ?? initial.outcomes[0]?.tokenId ?? '',
  );
  const { data: indexed } = useQuery({
    queryKey: ['market-detail', initial.market],
    queryFn: ({ signal }) =>
      readApi('marketDetails', { params: { market: initial.market }, signal }),
    initialData: initial,
    initialDataUpdatedAt: now * 1000,
    refetchInterval: 60_000,
  });
  const snapshot = useQuery({
    queryKey: ['market-snapshot', lens, initial.market],
    queryFn: () => readMarketSnapshot(initial.market, lens),
    refetchInterval: 15_000,
    staleTime: 10_000,
  });
  const status =
    indexed.status === 'trading' || indexed.status === 'upcoming'
      ? clock >= Number(indexed.timestampEnd)
        ? 'closed'
        : clock >= Number(indexed.timestampStart)
          ? 'trading'
          : 'upcoming'
      : indexed.status;
  const [market, live] = useMemo(() => {
    const pool = snapshot.data?.pool ?? indexed.pool;
    const market: MarketDetails = { ...indexed, pool, status };
    if (!snapshot.data) return [market, false] as const;
    const quotes = new Map(
      withImpliedProbabilities(snapshot.data.outcomes).map((outcome) => [
        outcome.tokenId,
        outcome,
      ]),
    );
    if (!indexed.outcomes.every(({ tokenId }) => quotes.has(tokenId)))
      return [market, false] as const;

    market.outcomes = indexed.outcomes.map((outcome) => {
      const quote = quotes.get(outcome.tokenId)!;
      const cap = marketCap(BigInt(quote.supply), BigInt(quote.price));
      return {
        ...outcome,
        ...quote,
        marketCap: cap.toString(),
        potentialMultiple: potentialMultiple(BigInt(pool), cap),
      };
    });
    market.totalMarketCap = market.outcomes
      .reduce((total, outcome) => total + BigInt(outcome.marketCap), 0n)
      .toString();
    return [market, true] as const;
  }, [indexed, snapshot.data, status]);
  const token = market.outcomes.some(({ tokenId }) => tokenId === selected)
    ? selected
    : (market.outcomes[0]?.tokenId ?? '');

  return (
    <div className="market-terminal">
      <TerminalHeader market={market} />
      <PriceChart market={market} initial={history} now={now} />
      <Outcomes
        market={market}
        selected={token}
        onSelect={setSelected}
        live={live}
        stale={snapshot.isError}
        busy={busy}
      />
      <div className="terminal-ticket">
        <TradePanel
          status={status}
          market={market}
          deployment={deployment}
          selection={{ token, onChange: setSelected }}
          startOpen={openTrade}
          onBusyChange={setBusy}
        />
      </div>
      <DetailTabs market={market} trades={trades} now={now} lens={lens} />
      <RelatedMarkets market={market} initial={related} />
    </div>
  );
}

export function MarketDetail(props: DetailProps) {
  return (
    <MarketClock now={props.now}>
      <MarketDetailBody {...props} />
    </MarketClock>
  );
}
