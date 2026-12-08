'use client';

import { ArrowUpRight, CheckCircle2, Clock3, Gavel } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { formatDate } from '../../lib/format';
import {
  externalEvidence,
  outcomeName,
  outcomeResult,
  type MarketDetails,
} from '../../lib/market-data';
import { Countdown, useMarketTime } from './clock';
import { StatusBadge } from './status-badge';

export function MarketResolution({ market }: { market: MarketDetails }) {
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
              <strong>
                {t(status === 'resolved' ? 'provisional' : 'answer')}
              </strong>
              {winners.map((outcome) => (
                <span key={outcome.tokenId}>
                  {status !== 'resolved' && (
                    <CheckCircle2 aria-hidden="true" className="size-4" />
                  )}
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
