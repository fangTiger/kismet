'use client';

import { useQuery } from '@tanstack/react-query';
import { CircleHelp, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { Dialog } from 'radix-ui';
import { readApi } from '../../lib/read-api';
import { formatUsdc } from '../../lib/format';
import { QueryState } from '../portfolio/query-state';
import { Button } from '../ui/button';

export function XpRules({
  week,
  defaultOpen = false,
}: {
  week?: string;
  defaultOpen?: boolean;
}) {
  const locale = useLocale();
  const t = useTranslations('Xp');
  const share = useTranslations('Share');
  const [open, setOpen] = useState(defaultOpen);
  const query = useQuery({
    queryKey: ['xp-rules', week],
    queryFn: ({ signal }) => readApi('xpRules', { query: { week }, signal }),
    enabled: open,
    staleTime: 60_000,
  });
  const formatTime = (value: string) =>
    new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date(value));
  const data = query.data;
  const rules = data?.rules;
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>
        <Button variant="outline">
          <CircleHelp size={16} />
          {t('how')}
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="tutorial-overlay" />
        <Dialog.Content className="share-dialog xp-rules-dialog surface">
          <div className="share-heading">
            <Dialog.Title>{t('how')}</Dialog.Title>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                className="icon-link"
                aria-label={share('close')}
              >
                <X size={18} />
              </Button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="small-copy">
            {t('notice')}
          </Dialog.Description>
          {data && rules ? (
            <>
              <dl className="xp-rule-list">
                <div>
                  <dt>{t('volume')}</dt>
                  <dd>
                    {t('volumeRule', {
                      weight: rules.volumeWeight,
                      cap: formatUsdc(rules.volumeCap, locale),
                    })}
                  </dd>
                </div>
                <div>
                  <dt>{t('holdings')}</dt>
                  <dd>
                    {t('holdingsRule', {
                      weight: rules.holdingWeight,
                      cap: formatUsdc(rules.holdingCap, locale),
                      hours: data.minHoldingSeconds / 3600,
                    })}
                  </dd>
                </div>
                {rules.blitzWeight !== undefined &&
                  rules.blitzCap !== undefined && (
                    <div>
                      <dt>Blitz XP</dt>
                      <dd>
                        {t('blitzRule', {
                          weight: rules.blitzWeight,
                          cap: formatUsdc(rules.blitzCap, locale),
                        })}
                      </dd>
                    </div>
                  )}
                <div>
                  <dt>{t('referrals')}</dt>
                  <dd>
                    {t('referralsRule', {
                      percent: rules.referralBps / 100,
                      threshold: rules.referralThreshold,
                      cap: rules.referralCap,
                      weeks: data.referralWeeks,
                    })}
                  </dd>
                </div>
                <div>
                  <dt>{t('settlement')}</dt>
                  <dd>
                    {t('settlementRule', {
                      time: formatTime(data.settlesAfter),
                    })}
                  </dd>
                  {data.settledAt && (
                    <dd>
                      {t('actualSettlement', {
                        time: formatTime(data.settledAt),
                      })}
                    </dd>
                  )}
                </div>
                <div>
                  <dt>{t('snapshot')}</dt>
                  <dd>
                    {t('version', {
                      version: rules.version,
                      time: formatTime(rules.effectiveAt),
                    })}
                  </dd>
                  {data.indexedBlock && (
                    <dd>{t('indexedBlock', { block: data.indexedBlock })}</dd>
                  )}
                  {data.configChecksum && (
                    <dd className="xp-checksum">
                      <code>{data.configChecksum}</code>
                    </dd>
                  )}
                  {!data.configChecksum && <dd>{t('estimateRule')}</dd>}
                </div>
              </dl>
            </>
          ) : (
            <QueryState
              error={query.isError}
              loading={query.isPending}
              empty={t('noRules')}
              retry={query.refetch}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
