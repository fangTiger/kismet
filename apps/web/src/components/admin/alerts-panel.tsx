'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { formatUsdc } from '../../lib/format';
import { Button } from '../ui/button';
import { adminApi } from './api';
import {
  AdminError,
  AdminLoading,
  AdminRefresh,
  AdminSection,
  useAdminQuery,
} from './shared';

export function AlertsPanel({ actor }: { actor: string }) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [acknowledging, setAcknowledging] = useState<number>();
  const [error, setError] = useState<unknown>();
  const alerts = useAdminQuery(
    ['alerts', actor],
    () =>
      adminApi('alerts', {
        query: { limit: '200' },
      }),
    15_000,
  );
  const solvency = useAdminQuery(
    ['solvency', actor],
    () => adminApi('solvency'),
    30_000,
  );
  const time = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: 'UTC',
  });

  async function acknowledge(id: number) {
    setAcknowledging(id);
    setError(undefined);
    try {
      await adminApi('acknowledgeAlert', { id });
      await alerts.refetch();
    } catch (cause) {
      setError(cause);
    } finally {
      setAcknowledging(undefined);
    }
  }

  function amount(value: string | null) {
    return value === null ? t('unknown') : `${formatUsdc(value, locale)} USDC`;
  }

  return (
    <>
      <AdminSection
        title={t('alerts')}
        controls={
          <AdminRefresh
            busy={alerts.isFetching}
            reload={() => void alerts.refetch()}
          />
        }
      >
        <AdminError error={alerts.error ?? error} />
        {alerts.isPending && <AdminLoading />}
        {alerts.data?.items.length === 0 && <p>{t('emptyAlerts')}</p>}
        {!!alerts.data?.items.length && (
          <div className="admin-table-wrap">
            <table className="admin-table admin-alert-table">
              <thead>
                <tr>
                  <th>{t('level')}</th>
                  <th>{t('type')}</th>
                  <th>{t('count')}</th>
                  <th>{t('firstSeen')}</th>
                  <th>{t('lastSeen')}</th>
                  <th>{t('ackStatus')}</th>
                  <th>{t('ackActor')}</th>
                  <th className="admin-alert-actions">{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {alerts.data.items.map((alert) => (
                  <tr
                    key={alert.id}
                    className={
                      !alert.acknowledgedAt &&
                      (alert.level === 'critical' ||
                        alert.type.startsWith('solvency-'))
                        ? 'admin-priority'
                        : undefined
                    }
                  >
                    <td>{t(alert.level)}</td>
                    <th scope="row">
                      <code>{alert.type}</code>
                      <details className="admin-alert-subject">
                        <summary title={alert.subject}>{alert.subject}</summary>
                        <small>{alert.subject}</small>
                      </details>
                    </th>
                    <td>{alert.count}</td>
                    <td>
                      <time dateTime={alert.firstSeenAt}>
                        {time.format(new Date(alert.firstSeenAt))} UTC
                      </time>
                    </td>
                    <td>
                      <time dateTime={alert.lastSeenAt}>
                        {time.format(new Date(alert.lastSeenAt))} UTC
                      </time>
                    </td>
                    <td>
                      {alert.acknowledgedAt
                        ? t('acknowledged')
                        : t('unacknowledged')}
                    </td>
                    <td>
                      <code>{alert.acknowledgedBy ?? '—'}</code>
                    </td>
                    <td className="admin-alert-actions">
                      {!alert.acknowledgedAt && (
                        <Button
                          variant="outline"
                          disabled={acknowledging !== undefined}
                          onClick={() => void acknowledge(alert.id)}
                        >
                          {t('acknowledge')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSection>
      <AdminSection
        title={t('solvency')}
        controls={
          <AdminRefresh
            busy={solvency.isFetching}
            reload={() => void solvency.refetch()}
          />
        }
      >
        <AdminError error={solvency.error} />
        {solvency.isPending && <AdminLoading />}
        {solvency.data && (
          <p className="small-copy">
            {t('snapshotBlock', {
              block: solvency.data.blockNumber ?? t('unknown'),
            })}
          </p>
        )}
        {solvency.data?.items.length === 0 && <p>{t('emptySolvency')}</p>}
        {!!solvency.data?.items.length && (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('market')}</th>
                  <th>{t('balance')}</th>
                  <th>totalMarketCap</th>
                  <th>{t('difference')}</th>
                </tr>
              </thead>
              <tbody>
                {solvency.data.items.map((item) => (
                  <tr
                    key={item.market}
                    className={
                      item.difference?.startsWith('-')
                        ? 'admin-priority'
                        : undefined
                    }
                  >
                    <th scope="row">
                      <code>{item.market}</code>
                    </th>
                    <td>{amount(item.balance)}</td>
                    <td>{amount(item.totalMarketCap)}</td>
                    <td>{amount(item.difference)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AdminSection>
    </>
  );
}
