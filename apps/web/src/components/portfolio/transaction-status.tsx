'use client';

import { useLocale, useTranslations } from 'next-intl';
import type { Hash } from 'viem';
import { formatUsdc } from '../../lib/format';
import { arcscan } from '../../lib/market-data';
import type { PortfolioTransactions } from './use-portfolio-transactions';
import { NonceRecoveryButton } from '../wallet/nonce-recovery-button';

export function ReceiptLink({ hash }: { hash: Hash }) {
  const t = useTranslations('Trade');
  return (
    <a
      className="text-link"
      href={`${arcscan}/tx/${hash}`}
      target="_blank"
      rel="noopener noreferrer"
    >
      {t('receipt')}
    </a>
  );
}

export function TransactionStatus({
  activity,
  approvalOnly,
}: {
  activity?: PortfolioTransactions['activities'][string];
  approvalOnly?: boolean;
}) {
  const t = useTranslations('Portfolio');
  const trade = useTranslations('Trade');
  const errors = useTranslations('TradeErrors');
  const locale = useLocale();
  if (!activity) return null;
  const { stage, approval, payout, badgeError, indexing } = activity;
  const message = badgeError
    ? t(badgeError)
    : stage?.phase === 'failure'
      ? errors(stage.issue)
      : stage?.phase === 'success' && (approval || approvalOnly)
        ? trade('approvalSuccess')
        : stage?.phase === 'success'
          ? t('confirmed')
          : stage
            ? trade(stage.phase)
            : trade('checking');

  return (
    <div className="small-copy portfolio-activity" role="status">
      {approval && (
        <p>{t('approvalStep', { current: approval[0], total: approval[1] })}</p>
      )}
      <p
        className={
          stage?.phase === 'failure' || badgeError ? 'trade-warning' : undefined
        }
      >
        {payout === undefined
          ? message
          : t('payoutReceived', { amount: formatUsdc(payout, locale) })}
        {stage && 'hash' in stage && stage.hash && (
          <>
            {' '}
            · <ReceiptLink hash={stage.hash} />
          </>
        )}
      </p>
      {stage?.phase === 'failure' && stage.recovery && (
        <NonceRecoveryButton abandon={stage.recovery.abandon} />
      )}
      {indexing && (
        <p>{trade(indexing === 'waiting' ? 'indexing' : 'indexUnavailable')}</p>
      )}
    </div>
  );
}
