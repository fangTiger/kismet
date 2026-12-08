'use client';

import { useQuery } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  Medal,
  Search,
  Sparkles,
} from 'lucide-react';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import { useLocale, useTranslations } from 'next-intl';
import { useDeferredValue, useState } from 'react';
import { isAddress, type Address } from 'viem';
import { readApi } from '../../lib/read-api';
import { xpSharePaths } from '../../lib/share';
import { QueryState } from '../portfolio/query-state';
import { ShareCard } from '../social/share-card';
import { Button } from '../ui/button';
import { Select } from '../ui/select';
import { useUserWallet } from '../wallet/use-user-wallet';
import { XpRules } from './xp-rules';

type Data = ReadResponse<'leaderboard'>;
type Entry = Data['entries'][number];
type Scope = ReadQuery<'leaderboard'>['scope'];
type Selection = { scope: Scope; week?: string };
const pageSize = 10;

function Trader({ row }: { row: Entry }) {
  const hue = 195 + (Number.parseInt(row.shareId.slice(-4), 16) % 58);
  const letter = row.displayName
    ? Array.from(row.displayName)[0]
    : row.address.slice(2, 4);
  return (
    <span className="xp-trader">
      <span
        className="xp-avatar"
        style={{
          background: `linear-gradient(145deg, hsl(${hue} 85% 41%), hsl(${hue + 18} 62% 22%))`,
        }}
        aria-hidden="true"
      >
        {letter?.toUpperCase()}
      </span>
      <span>
        <strong>{row.displayName ?? row.address}</strong>
        {row.displayName && <small>{row.address}</small>}
      </span>
    </span>
  );
}

function Rank({ rank }: { rank: number }) {
  return (
    <span className="xp-rank" data-medal={rank <= 3 ? rank : undefined}>
      {rank <= 3 && <Medal size={15} aria-hidden="true" />}
      {rank}
    </span>
  );
}

function Rankings({
  data,
  viewer,
  selection,
  loading,
  error,
  retry,
  search,
  setSearch,
}: {
  data?: Data;
  viewer?: Address;
  selection: Selection;
  loading: boolean;
  error: boolean;
  retry: () => unknown;
  search: string;
  setSearch: (value: string) => void;
}) {
  const t = useTranslations('Xp');
  const locale = useLocale();
  const [page, setPage] = useState(0);
  const term = useDeferredValue(search.trim().toLowerCase());
  const address = isAddress(term) ? term : undefined;
  const lookup = useQuery({
    queryKey: ['leaderboard', selection.scope, selection.week, address],
    enabled: Boolean(address && address !== viewer),
    queryFn: ({ signal }) =>
      readApi('leaderboard', {
        query: { ...selection, viewer: address },
        signal,
      }),
    staleTime: 30_000,
  });
  const own = data?.viewerEntry;
  const result = address === viewer ? own : lookup.data?.viewerEntry;
  const matches = address
    ? result
      ? [result]
      : []
    : (data?.entries.filter(
        (row) =>
          !term ||
          [row.address, row.displayName].some((value) =>
            value?.toLowerCase().includes(term),
          ),
      ) ?? []);
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Math.min(page, pages - 1);
  const leaderboard = data?.entries[0];
  const number = new Intl.NumberFormat(locale);
  const delta = new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' });
  const target = BigInt(leaderboard?.totalXp ?? '0');

  function row(entry: Entry, pinned = false) {
    const ratio =
      target === 0n ? 0 : Number((BigInt(entry.totalXp) * 1000n) / target) / 10;
    return (
      <tr
        key={entry.shareId}
        data-viewer={entry.shareId === own?.shareId || undefined}
      >
        <td>
          <Rank rank={entry.rank} />
        </td>
        <th scope="row">
          <Trader row={entry} />
          {pinned && <small className="xp-pinned">{t('myRank')}</small>}
        </th>
        <td>
          <meter
            className="xp-meter"
            min={0}
            max={100}
            value={ratio}
            aria-label={t('progress')}
            title={`${number.format(ratio)}%`}
          />
        </td>
        <td>
          <strong>{number.format(BigInt(entry.totalXp))}</strong>
          <small
            className="xp-delta"
            data-direction={
              entry.weekDelta && BigInt(entry.weekDelta) < 0n ? 'down' : 'up'
            }
          >
            {entry.weekDelta == null
              ? '—'
              : delta.format(BigInt(entry.weekDelta))}
          </small>
        </td>
        <td>
          <ShareCard
            iconOnly
            paths={xpSharePaths(locale, entry.shareId, selection)}
            caption={t('shareCaption', {
              address: entry.address,
              xp: number.format(BigInt(entry.totalXp)),
            })}
            filename="kismet-xp.png"
          />
        </td>
      </tr>
    );
  }

  return (
    <section
      className="xp-rankings"
      id="rankings"
      aria-labelledby="rankings-heading"
    >
      <div className="xp-rankings-header">
        <h2 id="rankings-heading">{t('rankings')}</h2>
        <label className="xp-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label={t('search')}
            placeholder={t('search')}
            value={search}
            onChange={(event) => {
              setPage(0);
              setSearch(event.target.value);
            }}
          />
        </label>
      </div>
      {(own || matches.length > 0) && (
        <div className="xp-table-wrap">
          <table className="xp-table">
            <thead>
              <tr>
                <th scope="col">{t('rank')}</th>
                <th scope="col">{t('trader')}</th>
                <th scope="col">{t('progress')}</th>
                <th scope="col">
                  XP <small>{t('weeklyChange')}</small>
                </th>
                <th scope="col">
                  <span className="sr-only">{t('share')}</span>
                </th>
              </tr>
            </thead>
            {own && <tbody>{row(own, true)}</tbody>}
            <tbody>
              {matches
                .slice(current * pageSize, (current + 1) * pageSize)
                .map((entry) => row(entry))}
            </tbody>
          </table>
        </div>
      )}
      {viewer && data && !own && (
        <p className="xp-status small-copy">{t('unranked')}</p>
      )}
      {!matches.length && (
        <div className="xp-status">
          <QueryState
            error={error || lookup.isError}
            loading={loading || Boolean(address && lookup.isFetching)}
            empty={t(term ? 'noMatches' : 'empty')}
            retry={lookup.isError ? lookup.refetch : retry}
          />
        </div>
      )}
      {pages > 1 && (
        <nav className="xp-pagination" aria-label={t('pagination')}>
          <Button
            variant="outline"
            disabled={current === 0}
            aria-label={t('previous')}
            onClick={() => setPage(current - 1)}
          >
            <ArrowLeft size={16} />
          </Button>
          <span>{t('page', { current: current + 1, pages })}</span>
          <Button
            variant="outline"
            disabled={current + 1 >= pages}
            aria-label={t('next')}
            onClick={() => setPage(current + 1)}
          >
            <ArrowRight size={16} />
          </Button>
        </nav>
      )}
    </section>
  );
}

function Spotlight({ data, selection }: { data?: Data; selection: Selection }) {
  const t = useTranslations('Xp');
  const locale = useLocale();
  const [mine, setMine] = useState(false);
  const own = data?.viewerEntry;
  const showMine = mine && Boolean(own);
  const row = showMine ? own : data?.entries[0];
  const second = data?.entries[1];
  const number = new Intl.NumberFormat(locale);
  const delta = new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' });
  const gap =
    row && second && row.rank === 1
      ? BigInt(row.totalXp) - BigInt(second.totalXp)
      : null;
  return (
    <aside className="xp-spotlight" aria-labelledby="xp-spotlight-title">
      <div className="xp-spotlight-heading">
        <h2 id="xp-spotlight-title">
          <Award size={17} aria-hidden="true" />
          {t('spotlight')}
        </h2>
        {own && (
          <div className="view-toggle" role="group" aria-label={t('spotlight')}>
            <button
              type="button"
              aria-pressed={!showMine}
              onClick={() => setMine(false)}
            >
              {t('leader')}
            </button>
            <button
              type="button"
              aria-pressed={showMine}
              onClick={() => setMine(true)}
            >
              {t('me')}
            </button>
          </div>
        )}
      </div>
      {row ? (
        <>
          <div className="xp-spotlight-trader">
            <Trader row={row} />
            <Rank rank={row.rank} />
          </div>
          <p className="xp-spotlight-value">
            {number.format(BigInt(row.totalXp))} <small>XP</small>
          </p>
          <dl className="xp-comparison">
            <div>
              <dt>{t('ahead')}</dt>
              <dd>{gap === null ? '—' : number.format(gap)}</dd>
            </div>
            <div>
              <dt>{t('previousWeek')}</dt>
              <dd>
                {row.previousWeekDelta == null
                  ? '—'
                  : delta.format(BigInt(row.previousWeekDelta))}
              </dd>
            </div>
          </dl>
          <ShareCard
            emphasized
            paths={xpSharePaths(locale, row.shareId, selection)}
            caption={t('shareCaption', {
              address: row.address,
              xp: number.format(BigInt(row.totalXp)),
            })}
            filename="kismet-xp.png"
          />
        </>
      ) : (
        <p className="small-copy">{t('noLeader')}</p>
      )}
    </aside>
  );
}

type BoardProps = { initial?: Data; openRules?: boolean };
export function ConnectedXpLeaderboard(props: BoardProps) {
  const { address } = useUserWallet();
  return (
    <XpLeaderboard
      {...props}
      viewer={address?.toLowerCase() as Address | undefined}
    />
  );
}

export function XpLeaderboard({
  viewer,
  initial,
  openRules,
}: BoardProps & { viewer?: Address }) {
  const t = useTranslations('Xp');
  const locale = useLocale();
  const [scope, setScope] = useState<Scope>('total');
  const [week, setWeek] = useState('');
  const [search, setSearch] = useState('');
  const selection = {
    scope,
    week: scope === 'week' ? week || undefined : undefined,
  };
  const result = useQuery({
    queryKey: ['leaderboard', selection.scope, selection.week, viewer],
    queryFn: ({ signal }) =>
      readApi('leaderboard', { query: { ...selection, viewer }, signal }),
    initialData: scope === 'total' && !viewer ? initial : undefined,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const data = result.data;
  const summary = data ?? initial;
  const number = new Intl.NumberFormat(locale);
  return (
    <div className="xp-page">
      <header className="xp-header">
        <div>
          <h1>
            <Sparkles aria-hidden="true" size={27} />
            {t('title')}
          </h1>
          <p>{t('notice')}</p>
        </div>
        <div className="xp-controls">
          <div className="view-toggle" role="group" aria-label={t('scope')}>
            <button
              type="button"
              aria-pressed={scope === 'total'}
              onClick={() => setScope('total')}
            >
              {t('totalWithEstimate')}
            </button>
            <button
              type="button"
              aria-pressed={scope === 'week'}
              onClick={() => setScope('week')}
            >
              {t('weekly')}
            </button>
          </div>
          {scope === 'week' && (
            <Select
              aria-label={t('week')}
              value={week}
              onChange={(event) => setWeek(event.target.value)}
            >
              <option value="">{t('estimated')}</option>
              {Array.from(
                new Set([
                  ...(summary?.settledWeeks ?? []),
                  ...(week ? [week] : []),
                ]),
              ).map((date) => (
                <option value={date} key={date}>
                  {date} UTC
                </option>
              ))}
            </Select>
          )}
          <XpRules week={selection.week} defaultOpen={openRules} />
        </div>
      </header>
      <dl className="xp-stats">
        <div>
          <dt>{t('totalWithEstimate')}</dt>
          <dd>
            {summary
              ? number.format(
                  BigInt(summary.distributedXp) +
                    BigInt(summary.currentWeekEstimatedXp),
                )
              : '—'}{' '}
            <small>XP</small>
          </dd>
          {summary && (
            <small>
              {t('estimateBreakdown', {
                settled: number.format(BigInt(summary.distributedXp)),
                estimate: number.format(BigInt(summary.currentWeekEstimatedXp)),
              })}
            </small>
          )}
        </div>
        <div>
          <dt>{t('ranked')}</dt>
          <dd>{data ? number.format(data.rankedTraders) : '—'}</dd>
        </div>
        <div>
          <dt>{t('updated')}</dt>
          <dd>
            {summary?.lastSettledAt
              ? `${new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(summary.lastSettledAt))} UTC`
              : '—'}
          </dd>
        </div>
      </dl>
      <div className="xp-columns">
        <Rankings
          key={`${scope}/${selection.week ?? ''}`}
          data={data}
          viewer={viewer}
          selection={selection}
          loading={result.isPending}
          error={result.isError}
          retry={result.refetch}
          search={search}
          setSearch={setSearch}
        />
        <Spotlight data={data} selection={selection} />
      </div>
    </div>
  );
}
