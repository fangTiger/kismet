'use client';

import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { adminApi } from './api';
import {
  AdminError,
  AdminLoading,
  AdminRefresh,
  AdminSection,
  CopyValue,
  useAdminQuery,
} from './shared';

const fields = [
  'safe',
  'to',
  'value',
  'data',
  'operation',
  'safeTxGas',
  'baseGas',
  'gasPrice',
  'gasToken',
  'refundReceiver',
  'nonce',
  'safeTxHash',
  'questionIds',
  'command',
] as const;

export function FinalisationsPanel({ actor }: { actor: string }) {
  const t = useTranslations('Admin');
  const storageKey = `kismet:admin:finalisation:${actor.toLowerCase()}`;
  const previous = useRef<string | null | undefined>(undefined);
  const [invalidated, setInvalidated] = useState(false);
  const query = useAdminQuery(
    ['finalisations', actor],
    async () => {
      if (previous.current === undefined) {
        try {
          previous.current = sessionStorage.getItem(storageKey);
        } catch {
          previous.current = null;
        }
      }
      const result = await adminApi('finalisations', {
        query: previous.current
          ? { previousSafeTxHash: previous.current }
          : undefined,
      });
      if (result.previousInvalidated) setInvalidated(true);
      previous.current = result.transaction?.safeTxHash ?? null;
      try {
        if (previous.current)
          sessionStorage.setItem(storageKey, previous.current);
        else sessionStorage.removeItem(storageKey);
      } catch {
        // 浏览器禁用存储时仍能在当前页面追踪上一个哈希。
      }
      return result;
    },
    15_000,
  );
  const tx = query.data?.transaction;

  return (
    <AdminSection
      title={t('finalisations')}
      controls={
        <AdminRefresh
          busy={query.isFetching}
          reload={() => void query.refetch()}
        />
      }
    >
      <AdminError error={query.error} />
      {query.isPending && <AdminLoading />}
      {invalidated && (
        <p role="alert" className="admin-feedback admin-priority">
          {t('previousInvalidated')}
        </p>
      )}
      {query.data && !tx && <p>{t('emptyFinalisations')}</p>}
      {tx && (
        <dl className="admin-safe">
          {fields.map((field) => (
            <CopyValue
              key={`${tx.safeTxHash}:${field}`}
              label={field}
              value={
                field === 'questionIds'
                  ? JSON.stringify(tx.questionIds)
                  : String(tx[field])
              }
            />
          ))}
        </dl>
      )}
    </AdminSection>
  );
}
