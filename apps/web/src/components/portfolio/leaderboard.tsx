'use client';

import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import type { Address } from 'viem';
import { useAccount } from 'wagmi';
import { readApi } from '../../lib/read-api';
import { Select } from '../ui/select';
import { QueryState } from './query-state';

const scopes = ['current', 'settled', 'total'] as const;
type Scope = (typeof scopes)[number];

export function Leaderboard() {
  const wallet = useAccount();
  return (
    <LeaderboardTable
      viewer={wallet.isConnected ? wallet.address : undefined}
    />
  );
}

export function LeaderboardTable({ viewer }: { viewer?: Address }) {
  const t = useTranslations('Leaderboard');
  const portfolio = useTranslations('Portfolio');
  const locale = useLocale();
  const [scope, setScope] = useState<Scope>('current');
  const [selectedWeek, setSelectedWeek] = useState('');
  const current = useQuery({
    queryKey: ['leaderboard', 'week', viewer],
    queryFn: ({ signal }) =>
      readApi('leaderboard', { query: { scope: 'week', viewer }, signal }),
  });
  const weeks = current.data?.settledWeeks ?? [];
  const week = selectedWeek || weeks[0];
  const alternate = useQuery({
    queryKey: [
      'leaderboard',
      scope,
      scope === 'settled' ? week : undefined,
      viewer,
    ],
    enabled: scope === 'total' || (scope === 'settled' && Boolean(week)),
    queryFn: ({ signal }) =>
      readApi('leaderboard', {
        query:
          scope === 'total'
            ? { scope: 'total', viewer }
            : { scope: 'week', week, viewer },
        signal,
      }),
  });
  const result =
    scope === 'current' || (scope === 'settled' && !week) ? current : alternate;
  const data = scope === 'settled' && !week ? undefined : result.data;
  const number = new Intl.NumberFormat(locale);

  return (
    <div className="portfolio-page">
      <header className="market-intro">
        <h1>{t('title')}</h1>
        <p>{t('description')}</p>
      </header>
      <section className="surface detail-section portfolio-section">
        <div className="portfolio-row">
          <div className="chart-ranges" role="group" aria-label={t('scope')}>
            {scopes.map((key) => (
              <button
                type="button"
                key={key}
                aria-pressed={scope === key}
                onClick={() => setScope(key)}
              >
                {t(key)}
              </button>
            ))}
          </div>
          {scope === 'settled' && week && (
            <Select
              aria-label={portfolio('weekUtc')}
              value={week}
              onChange={(event) => setSelectedWeek(event.target.value)}
            >
              {weeks.map((date) => (
                <option key={date} value={date}>
                  {date}
                </option>
              ))}
            </Select>
          )}
        </div>
        {data?.week && (
          <p className="small-copy">
            {portfolio('weekUtc')} {data.week} ·{' '}
            {portfolio(data.estimated ? 'estimated' : 'settled')}
            {data.ruleVersion && (
              <> · {portfolio('currentRules', { version: data.ruleVersion })}</>
            )}
          </p>
        )}
        {result.isError || !data?.entries.length ? (
          <QueryState
            error={result.isError}
            loading={result.isPending}
            empty={t(scope === 'settled' && !week ? 'noSettled' : 'empty')}
            retry={result.refetch}
          />
        ) : (
          <div className="portfolio-table-wrap">
            <table className="portfolio-table">
              <thead>
                <tr>
                  <th scope="col">{t('rank')}</th>
                  <th scope="col">{t('address')}</th>
                  <th scope="col">{portfolio('activityXp')}</th>
                  <th scope="col">{portfolio('referralXp')}</th>
                  <th scope="col">{portfolio('points')}</th>
                </tr>
              </thead>
              <tbody>
                {data.entries.map((row) => (
                  <tr
                    key={row.rank}
                    data-viewer={data.viewerRank === row.rank || undefined}
                  >
                    <td>{row.rank}</td>
                    <th scope="row">
                      <code>{row.address}</code>
                      {data.viewerRank === row.rank && (
                        <small>{t('you')}</small>
                      )}
                    </th>
                    <td>{number.format(BigInt(row.xp))}</td>
                    <td>{number.format(BigInt(row.referralXp))}</td>
                    <td>{number.format(BigInt(row.totalXp))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="small-copy">{portfolio('xpNotice')}</p>
      </section>
    </div>
  );
}
