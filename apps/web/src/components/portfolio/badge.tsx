'use client';

import { useQuery } from '@tanstack/react-query';
import { BadgeCheck } from 'lucide-react';
import { useTranslations } from 'next-intl';
import type { Address } from 'viem';
import { readApi } from '../../lib/read-api';
import { Button } from '../ui/button';
import { QueryState } from './query-state';
import { ReceiptLink, TransactionStatus } from './transaction-status';
import type { PortfolioTransactions } from './use-portfolio-transactions';

export function Badge({
  account,
  tx,
  wrongChain,
}: {
  account: Address;
  tx: PortfolioTransactions;
  wrongChain: boolean;
}) {
  const t = useTranslations('Portfolio');
  const query = useQuery({
    queryKey: ['portfolio-badge', account],
    refetchInterval: 30_000,
    queryFn: ({ signal }) =>
      readApi('userBadge', { params: { address: account }, signal }),
  });
  const badge = query.data;
  const activity = badge && tx.activities[badge.badge];
  const hash = badge && (badge.txHash ?? tx.claimed[badge.badge]?.hash);
  const claimed =
    badge?.claimed ||
    Boolean(hash) ||
    activity?.badgeError === 'badgeAlreadyClaimed';
  return (
    <section
      className="surface detail-section portfolio-section"
      id="badge"
      aria-labelledby="badge-title"
    >
      <div className="section-heading">
        <h2 id="badge-title">
          <BadgeCheck aria-hidden="true" className="size-5" />
          {t('badge')}
        </h2>
      </div>
      <p className="small-copy">{t('badgeNotice')}</p>
      {badge ? (
        <>
          <p>
            {t(
              claimed
                ? 'badgeClaimed'
                : badge.eligible
                  ? 'badgeEligible'
                  : 'badgeIneligible',
            )}
          </p>
          {claimed && hash && <ReceiptLink hash={hash} />}
          {badge.eligible && !claimed && (
            <div>
              <Button
                disabled={wrongChain || tx.busy || Boolean(tx.pending)}
                onClick={() => void tx.claimBadge(badge.badge)}
              >
                {t('claimBadge')}
              </Button>
              <p className="small-copy">{t('badgeExpiry')}</p>
            </div>
          )}
          <TransactionStatus activity={activity} />
        </>
      ) : (
        <QueryState
          error={query.isError}
          loading={query.isPending}
          empty=""
          retry={query.refetch}
        />
      )}
    </section>
  );
}
