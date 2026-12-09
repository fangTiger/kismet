'use client';

import { useQuery } from '@tanstack/react-query';
import type { ReadResponse } from 'kismet-api';
import { useLocale, useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { formatUsdc } from '../../lib/format';
import { readApi } from '../../lib/read-api';
import { QueryState } from './query-state';

export function ExperienceSummary({ data }: { data: ReadResponse<'userXp'> }) {
  const t = useTranslations('Portfolio');
  const locale = useLocale();
  const rules = data.currentRules;
  const number = (value: string) =>
    new Intl.NumberFormat(locale).format(BigInt(value));
  const percentage = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 2,
  });
  return (
    <>
      <p>{t('totalXp', { points: number(data.totalXp) })}</p>
      <div className="portfolio-table-wrap">
        <table className="portfolio-table">
          <thead>
            <tr>
              <th scope="col">{t('weekUtc')}</th>
              <th scope="col">{t('scoreStatus')}</th>
              <th scope="col">{t('ruleVersion')}</th>
              <th scope="col">{t('activityXp')}</th>
              <th scope="col">{t('referralXp')}</th>
              <th scope="col">{t('points')}</th>
            </tr>
          </thead>
          <tbody>
            {data.weeks.map((week) => (
              <tr key={week.week}>
                <th scope="row">
                  <time dateTime={week.week}>{week.week}</time>
                </th>
                <td>
                  <span className="source-label" data-live={week.estimated}>
                    {t(week.estimated ? 'estimated' : 'settled')}
                  </span>
                </td>
                <td>{week.ruleVersion}</td>
                <td>
                  {number(week.xp)}
                  {week.blitzXp !== '0' && (
                    <div className="small-copy">
                      {t('blitzXpIncluded', { points: number(week.blitzXp) })}
                    </div>
                  )}
                </td>
                <td>{number(week.referralXp)}</td>
                <td>{number(week.totalXp)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="portfolio-rules">
        <summary>{t('currentRules', { version: rules.version })}</summary>
        <ul className="small-copy">
          <li>
            {t('volumeRules', {
              weight: number(rules.volumeWeight),
              cap: formatUsdc(rules.volumeCap, locale),
            })}
          </li>
          <li>
            {t('holdRules', {
              weight: number(rules.holdingWeight),
              cap: formatUsdc(rules.holdingCap, locale),
            })}
          </li>
          {rules.blitzWeight !== undefined && rules.blitzCap !== undefined && (
            <li>
              {t('blitzRules', {
                weight: number(rules.blitzWeight),
                cap: formatUsdc(rules.blitzCap, locale),
              })}
            </li>
          )}
          <li>
            {t('referralRules', {
              threshold: number(rules.referralThreshold),
              rate: percentage.format(rules.referralBps / 10_000),
              cap: number(rules.referralCap),
            })}
          </li>
        </ul>
      </details>
    </>
  );
}

export function Experience({ account }: { account: Address }) {
  const t = useTranslations('Portfolio');
  const xp = useQuery({
    queryKey: ['portfolio-xp', account],
    queryFn: ({ signal }) =>
      readApi('userXp', { params: { address: account }, signal }),
  });
  return (
    <section
      className="surface detail-section portfolio-section"
      id="xp"
      aria-labelledby="xp-title"
    >
      <div className="section-heading">
        <h2 id="xp-title">{t('xp')}</h2>
      </div>
      <p className="small-copy">{t('xpNotice')}</p>
      {xp.data ? (
        <ExperienceSummary data={xp.data} />
      ) : (
        <QueryState
          error={xp.isError}
          loading={xp.isPending}
          empty=""
          retry={xp.refetch}
        />
      )}
    </section>
  );
}
