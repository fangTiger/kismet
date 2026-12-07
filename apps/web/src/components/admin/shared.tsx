'use client';

import { useQuery, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '../ui/button';
import { AdminApiError } from './api';

export function AdminError({ error }: { error: unknown }) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  if (!error) return null;
  let message = t('requestFailed');
  if (error instanceof AdminApiError) {
    if (error.status === 401) message = t('sessionExpired');
    else if (error.status === 403) message = t('denied');
    else if (locale === 'zh' && error.detail) message = error.detail;
    else if (error.status === 409) message = t('conflict');
    else if (error.status === 400) message = t('validation');
  }
  return (
    <p role="alert" className="admin-feedback">
      {message}
    </p>
  );
}

export function useAdminQuery<T>(
  key: QueryKey,
  load: () => Promise<T>,
  interval?: number,
) {
  const client = useQueryClient();
  const result = useQuery({
    queryKey: ['admin-data', ...key],
    queryFn: load,
    retry: false,
    refetchInterval: interval,
  });
  const error = result.error;
  useEffect(() => {
    if (error instanceof AdminApiError && [401, 403].includes(error.status))
      void client.invalidateQueries({ queryKey: ['admin-session'] });
  }, [client, error]);
  return result;
}

export function AdminSection({
  title,
  controls,
  children,
}: {
  title: string;
  controls?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="surface admin-section">
      <div className="admin-heading">
        <h2>{title}</h2>
        {controls}
      </div>
      {children}
    </section>
  );
}

export function AdminLoading() {
  const t = useTranslations('Admin');
  return (
    <p role="status" className="small-copy">
      {t('loading')}
    </p>
  );
}

export function AdminRefresh({
  busy,
  reload,
}: {
  busy: boolean;
  reload: () => void;
}) {
  const t = useTranslations('Admin');
  return (
    <Button variant="outline" disabled={busy} onClick={reload}>
      {t('refresh')}
    </Button>
  );
}

export function CopyValue({ label, value }: { label: string; value: string }) {
  const t = useTranslations('Admin');
  const [feedback, setFeedback] = useState<'copied' | 'copyFailed'>();
  return (
    <div className="admin-copy-row">
      <dt>{label}</dt>
      <dd>
        <code>{value}</code>
        <Button
          variant="outline"
          aria-label={t('copyField', { field: label })}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setFeedback('copied');
            } catch {
              setFeedback('copyFailed');
            }
          }}
        >
          {t('copy')}
        </Button>
        {feedback && (
          <span role="status" className="small-copy">
            {t(feedback)}
          </span>
        )}
      </dd>
    </div>
  );
}
