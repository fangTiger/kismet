'use client';

import { Pnl } from '../portfolio/pnl';
import { pnlReturn } from '../../lib/pnl';

import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { Tabs } from 'radix-ui';
import type { ReadResponse } from 'kismet-api';
import type { Address } from 'viem';
import {
  formatDate,
  formatMarketMoney,
  formatOt,
  formatPrice,
  formatProbability,
  formatRelativeTime,
} from '../../lib/format';
import {
  arcscan,
  marketTimeoutAt,
  outcomeName,
  type MarketDetails,
} from '../../lib/market-data';
import {
  readLivePosition,
  valueLivePosition,
} from '../../lib/portfolio/positions';
import { readApi } from '../../lib/read-api';
import { useUserWallet } from '../wallet/use-user-wallet';
import { useMarketTime } from './clock';
import { MarketResolution } from './market-resolution';
import { TimeoutNotice } from './timeout-notice';

type Trades = ReadResponse<'marketTrades'>;

function brief(address: Address) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function RecentTrades({
  market,
  initial,
  now,
}: {
  market: MarketDetails;
  initial: Trades;
  now: number;
}) {
  const t = useTranslations('Detail');
  const labels = useTranslations('Markets');
  const locale = useLocale();
  const clock = useMarketTime();
  const { data, isError } = useQuery({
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
  const outcomes = new Map(
    market.outcomes.map((outcome) => [
      outcome.tokenId,
      outcomeName(outcome, locale),
    ]),
  );
  return (
    <div className="terminal-table-scroll recent-trades">
      {isError && (
        <p className="small-copy" role="status">
          {labels('loadError')}
        </p>
      )}
      {data.items.length ? (
        <table className="terminal-table" aria-label={t('activity')}>
          <thead>
            <tr>
              <th>{t('type')}</th>
              <th>{labels('outcomeView')}</th>
              <th>{t('amount')}</th>
              <th>{t('executionPrice')}</th>
              <th title={t('tradeMarketCapHint')}>{labels('marketCap')}</th>
              <th>{t('realizedPnl')}</th>
              <th>{t('trader')}</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((trade) => {
              const average =
                BigInt(trade.otAmount) > 0n
                  ? (BigInt(trade.collateralAmount) * 10n ** 30n) /
                    BigInt(trade.otAmount)
                  : null;
              return (
                <tr key={`${trade.txHash}/${trade.logIndex}`}>
                  <td>
                    <a
                      href={`${arcscan}/tx/${trade.txHash}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t('tx', { hash: trade.txHash })}
                      className="activity-time"
                    >
                      <b data-side={trade.side} title={t(trade.side)}>
                        {trade.side === 'buy' ? 'B' : 'S'}
                      </b>
                      <time
                        dateTime={new Date(
                          Number(trade.blockTimestamp) * 1000,
                        ).toISOString()}
                        title={`${formatDate(trade.blockTimestamp, locale)} UTC`}
                      >
                        {formatRelativeTime(
                          trade.blockTimestamp,
                          clock,
                          locale,
                        )}
                      </time>
                    </a>
                  </td>
                  <td>{outcomes.get(trade.tokenId) ?? trade.tokenId}</td>
                  <td>{formatMarketMoney(trade.collateralAmount, locale)}</td>
                  <td>
                    {average === null
                      ? '—'
                      : `$${formatPrice(average, locale)}`}
                  </td>
                  <td>
                    {trade.marketCap === undefined
                      ? '—'
                      : formatMarketMoney(trade.marketCap, locale)}
                  </td>
                  <td>
                    <Pnl
                      value={trade.realizedPnl}
                      percent={trade.realizedReturn}
                    />
                  </td>
                  <td>
                    <a
                      title={trade.user}
                      href={`${arcscan}/address/${trade.user}`}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {brief(trade.user)} <ArrowUpRight size={12} />
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p className="tab-empty">{t('noTrades')}</p>
      )}
    </div>
  );
}

function MarketHolders({ market }: { market: MarketDetails }) {
  const t = useTranslations('Detail');
  const m = useTranslations('Markets');
  const locale = useLocale();
  const result = useQuery({
    queryKey: ['market-holders', market.market],
    queryFn: ({ signal }) =>
      readApi('marketHolders', {
        params: { market: market.market },
        query: { limit: '10' },
        signal,
      }),
    refetchInterval: 30_000,
  });
  if (result.isPending || result.isError)
    return (
      <p className="tab-empty" role="status">
        {m(result.isError ? 'loadError' : 'loading')}
      </p>
    );
  return (
    <div className="holder-groups">
      {market.outcomes.map((outcome) => {
        const name = outcomeName(outcome, locale);
        const holders =
          result.data.outcomes.find(
            ({ tokenId }) => tokenId === outcome.tokenId,
          )?.holders ?? [];
        return (
          <section key={outcome.tokenId}>
            <h3>{name}</h3>
            {holders.length ? (
              <div className="terminal-table-scroll">
                <table className="terminal-table" aria-label={name}>
                  <thead>
                    <tr>
                      <th>{t('holder')}</th>
                      <th>{t('amount')}</th>
                      <th>{t('shareOfSupply')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {holders.map(({ address, amount, share }) => (
                      <tr key={address}>
                        <td>
                          <a
                            href={`${arcscan}/address/${address}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={address}
                          >
                            {brief(address)} <ArrowUpRight size={12} />
                          </a>
                        </td>
                        <td>{formatOt(amount, locale)} OT</td>
                        <td>{formatProbability(share, locale)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="tab-empty">{t('noHolders')}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function MyPositions({
  market,
  lens,
}: {
  market: MarketDetails;
  lens: Address;
}) {
  const t = useTranslations('Detail');
  const m = useTranslations('Markets');
  const locale = useLocale();
  const { address } = useUserWallet();
  const position = useQuery({
    queryKey: ['market-position', address, market.market],
    enabled: Boolean(address),
    queryFn: async () =>
      valueLivePosition(await readLivePosition(market.market, lens, address!)),
    refetchInterval: 30_000,
  });
  const cost = useQuery({
    queryKey: ['market-position-cost', address, market.market],
    enabled: Boolean(address),
    queryFn: ({ signal }) =>
      readApi('userHoldings', { params: { address: address! }, signal }),
  });
  if (!address) return <p className="tab-empty">{t('positionsConnect')}</p>;
  if (position.isPending || position.isError)
    return (
      <p className="tab-empty" role="status">
        {m(position.isError ? 'loadError' : 'loading')}
      </p>
    );
  if (!position.data.length)
    return <p className="tab-empty">{t('noPositions')}</p>;

  return (
    <div className="terminal-table-scroll">
      <table className="terminal-table" aria-label={t('positions')}>
        <thead>
          <tr>
            <th>{m('outcomeView')}</th>
            <th>{t('amount')}</th>
            <th>{t('cost')}</th>
            <th title={t('markValueHint')}>{t('markValue')}</th>
            <th>{t('unrealizedPnl')}</th>
          </tr>
        </thead>
        <tbody>
          {position.data.map(({ tokenId, balance, estimatedValue }) => {
            const outcome = market.outcomes.find(
              (item) => item.tokenId === tokenId.toString(),
            );
            const ledger = cost.data?.find(
              (item) =>
                item.market === market.market &&
                item.tokenId === tokenId.toString(),
            );
            const indexedCost =
              ledger && BigInt(ledger.amount) === balance
                ? BigInt(ledger.cost)
                : undefined;
            const pnl =
              indexedCost === undefined
                ? undefined
                : estimatedValue - indexedCost;
            return (
              <tr key={tokenId}>
                <td>
                  {outcome ? outcomeName(outcome, locale) : tokenId.toString()}
                </td>
                <td>{formatOt(balance, locale)} OT</td>
                <td>
                  {indexedCost === undefined
                    ? '—'
                    : formatMarketMoney(indexedCost, locale)}
                </td>
                <td>{formatMarketMoney(estimatedValue, locale)}</td>
                <td>
                  <Pnl
                    value={pnl}
                    percent={
                      pnl === undefined || indexedCost === undefined
                        ? null
                        : pnlReturn(pnl, indexedCost)
                    }
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ResolutionTab({ market }: { market: MarketDetails }) {
  const d = useTranslations('Detail');
  const locale = useLocale();
  return (
    <div className="resolution-tab">
      <section className="rules-panel">
        <h3>{d('rules')}</h3>
        <p>{market.rules || d('ruleTiming')}</p>
        {market.evidenceRequirements && (
          <>
            <h3>{d('evidenceRequirements')}</h3>
            <p>{market.evidenceRequirements}</p>
          </>
        )}
        <dl className="resolution-dates">
          <div>
            <dt>{d('opens')}</dt>
            <dd>{formatDate(market.timestampStart, locale)} UTC</dd>
          </div>
          <div>
            <dt>{d('closes')}</dt>
            <dd>{formatDate(market.timestampEnd, locale)} UTC</dd>
          </div>
          {market.resolution.disputeWindowEndsAt && (
            <div>
              <dt>{d('disputeDeadline')}</dt>
              <dd>
                {formatDate(market.resolution.disputeWindowEndsAt, locale)} UTC
              </dd>
            </div>
          )}
          {market.status !== 'finalised' && (
            <div>
              <dt>{d('timeoutAt')}</dt>
              <dd>
                {formatDate(marketTimeoutAt(market.timestampEnd), locale)} UTC
              </dd>
            </div>
          )}
        </dl>
        {market.status === 'closed' && (
          <TimeoutNotice timestampEnd={market.timestampEnd} />
        )}
      </section>
      <MarketResolution market={market} />
      <section className="contract-panel">
        <h3>{d('contract')}</h3>
        <code>{market.market}</code>{' '}
        <a
          className="text-link"
          href={`${arcscan}/address/${market.market}`}
          target="_blank"
          rel="noopener noreferrer"
        >
          {d('explorer')} <ArrowUpRight size={14} />
        </a>
      </section>
    </div>
  );
}

export function DetailTabs({
  market,
  trades,
  now,
  lens,
}: {
  market: MarketDetails;
  trades: Trades;
  now: number;
  lens: Address;
}) {
  const t = useTranslations('Detail');
  const tabs = ['activity', 'holders', 'positions', 'resolutionTab'] as const;
  return (
    <Tabs.Root className="surface terminal-tabs" defaultValue="activity">
      <Tabs.List className="terminal-tab-list" aria-label={t('detailTabs')}>
        {tabs.map((tab) => (
          <Tabs.Trigger value={tab} key={tab}>
            {t(tab)}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content value="activity">
        <RecentTrades market={market} initial={trades} now={now} />
      </Tabs.Content>
      <Tabs.Content value="holders">
        <MarketHolders market={market} />
      </Tabs.Content>
      <Tabs.Content value="positions">
        <MyPositions market={market} lens={lens} />
      </Tabs.Content>
      <Tabs.Content value="resolutionTab">
        <ResolutionTab market={market} />
      </Tabs.Content>
    </Tabs.Root>
  );
}
