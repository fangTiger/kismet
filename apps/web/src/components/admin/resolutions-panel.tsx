'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { maxResolutionCorrections } from 'kismet-api';
import { useLocale, useTranslations } from 'next-intl';
import { AlertDialog } from 'radix-ui';
import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../../lib/format';
import { arcscan, externalEvidence } from '../../lib/market-data';
import { Button } from '../ui/button';
import { adminApi, type AdminInput, type AdminResult } from './api';
import {
  AdminError,
  AdminLoading,
  AdminRefresh,
  AdminSection,
  useAdminQuery,
} from './shared';

type Market = AdminResult<'resolutions'>['items'][number];
type Preview = AdminResult<'previewResolution'>;
type Result = AdminResult<'submitResolution'>;
type Attempt = { preview: Preview; result: Result };

function DecisionForm({
  market,
  disabled,
  submit,
}: {
  market: Market;
  disabled: boolean;
  submit: (preview: Preview) => Promise<void>;
}) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [answer, setAnswer] = useState('');
  const [uri, setUri] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const lock = useRef(false);
  const exhausted = market.correctionsUsed >= maxResolutionCorrections;
  const canResolve = !exhausted;
  const canRevoke = !exhausted && market.currentAnswer !== '0';
  const resolveLabel =
    market.currentAnswer === '0' ? 'previewDecision' : 'previewCorrection';

  function outcome(mask: string) {
    if (mask === '0') return t('noAnswer');
    return (
      market.outcomes
        .filter(({ answer }) => (BigInt(answer) & BigInt(mask)) !== 0n)
        .map(({ name }) => name[locale])
        .join(' / ') || mask
    );
  }

  async function run(work: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await work();
    } catch (cause) {
      setError(cause);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function requestPreview(action: 'resolve' | 'unresolve') {
    const questionId = market.questionId;
    const body: AdminInput<'previewResolution'> =
      action === 'resolve'
        ? { questionId, action, answer, evidenceUri: uri.trim() }
        : { questionId, action };
    return run(async () =>
      setPreview(await adminApi('previewResolution', { body })),
    );
  }

  const proposed =
    preview?.params.action === 'resolve'
      ? outcome(preview.params.answer)
      : t('revoke');
  const evidenceUri =
    preview?.params.action === 'resolve'
      ? preview.params.evidenceUri
      : market.evidenceUri;
  const evidenceHref = externalEvidence(evidenceUri);
  return (
    <article className="admin-decision">
      <div className="admin-heading">
        <h3>{market.title[locale]}</h3>
        <span className="small-copy">{t(market.status)}</span>
      </div>
      <p>
        <code>{market.market}</code>
      </p>
      <dl className="admin-decision-summary">
        <div>
          <dt>{t('currentAnswer')}</dt>
          <dd>{outcome(market.currentAnswer)}</dd>
        </div>
        <div>
          <dt>{t('correctionsUsed')}</dt>
          <dd>
            {market.correctionsUsed} / {maxResolutionCorrections}
          </dd>
        </div>
        {market.disputeWindowEndsAt && (
          <div>
            <dt>{t('windowEnds')}</dt>
            <dd>{formatDate(market.disputeWindowEndsAt, locale)} UTC</dd>
          </div>
        )}
      </dl>
      <form
        className="admin-form-grid"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            canResolve &&
            answer &&
            answer !== market.currentAnswer &&
            externalEvidence(uri.trim())
          )
            void requestPreview('resolve');
        }}
      >
        <label className="admin-field">
          {t('winningOutcome')}
          <select
            value={answer}
            disabled={!canResolve || busy || disabled}
            onChange={(event) => setAnswer(event.target.value)}
          >
            <option value="">{t('selectOutcome')}</option>
            {market.outcomes.map(({ answer, name }) => (
              <option key={answer} value={answer}>
                {name[locale]}
              </option>
            ))}
          </select>
        </label>
        <label className="admin-field">
          {t('evidenceLink')}
          <input
            value={uri}
            disabled={!canResolve || busy || disabled}
            onChange={(event) => setUri(event.target.value)}
            maxLength={4096}
          />
        </label>
        <div className="admin-wide flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={
              busy ||
              disabled ||
              !canResolve ||
              !answer ||
              answer === market.currentAnswer ||
              !externalEvidence(uri.trim())
            }
          >
            {t(resolveLabel)}
          </Button>
          {market.currentAnswer !== '0' && (
            <Button
              variant="outline"
              disabled={busy || disabled || !canRevoke}
              onClick={() => void requestPreview('unresolve')}
            >
              {t('previewRevoke')}
            </Button>
          )}
        </div>
      </form>
      {exhausted && <p className="small-copy">{t('correctionsExhausted')}</p>}
      <AdminError error={error} />

      <AlertDialog.Root
        open={Boolean(preview)}
        onOpenChange={(open) => {
          if (!open && !busy) setPreview(undefined);
        }}
      >
        <AlertDialog.Portal>
          <AlertDialog.Overlay className="trade-sheet-overlay consent-overlay" />
          {preview && (
            <AlertDialog.Content className="surface consent-dialog">
              <AlertDialog.Title className="text-xl font-semibold">
                {t('confirmDecision')}
              </AlertDialog.Title>
              <AlertDialog.Description>
                {market.title[locale]}
              </AlertDialog.Description>
              <dl className="admin-confirmation">
                <dt>{t('proposedAnswer')}</dt>
                <dd>{proposed}</dd>
                <dt>{t('evidenceLink')}</dt>
                <dd>
                  {evidenceHref ? (
                    <a
                      href={evidenceHref}
                      className="underline"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {evidenceUri}
                    </a>
                  ) : (
                    (evidenceUri ?? '—')
                  )}
                </dd>
                <dt>{t('currentAnswer')}</dt>
                <dd>{outcome(preview.snapshot.currentAnswer)}</dd>
                <dt>{t('correctionsUsed')}</dt>
                <dd>{preview.snapshot.correctionsUsed}</dd>
                <dt>{t('windowSeconds')}</dt>
                <dd>{preview.snapshot.disputeWindowSeconds}</dd>
              </dl>
              <AdminError error={error} />
              <div className="flex flex-wrap justify-end gap-2">
                <AlertDialog.Cancel asChild>
                  <Button variant="outline" disabled={busy}>
                    {t('cancel')}
                  </Button>
                </AlertDialog.Cancel>
                <Button
                  disabled={busy || disabled}
                  onClick={() =>
                    void run(async () => {
                      await submit(preview);
                      setPreview(undefined);
                      setAnswer('');
                      setUri('');
                    })
                  }
                >
                  {t(busy ? 'loading' : 'submitDecision')}
                </Button>
              </div>
            </AlertDialog.Content>
          )}
        </AlertDialog.Portal>
      </AlertDialog.Root>
    </article>
  );
}

export function ResolutionsPanel({ actor }: { actor: string }) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const client = useQueryClient();
  const list = useAdminQuery(
    ['resolutions', actor],
    () => adminApi('resolutions'),
    15_000,
  );
  const [attempt, setAttempt] = useState<Attempt>();
  const status = useQuery({
    queryKey: [
      'admin-data',
      'resolution-status',
      actor,
      attempt?.preview.confirmation.fingerprint,
    ],
    queryFn: () => {
      if (!attempt) throw new Error('缺少待确认判定');
      return adminApi('resolutionStatus', {
        query: {
          questionId: attempt.preview.params.questionId,
          fingerprint: attempt.preview.confirmation.fingerprint,
        },
      });
    },
    enabled: attempt?.result.status === 'pending',
    retry: false,
    refetchInterval: (query) =>
      !query.state.data || query.state.data.status === 'pending'
        ? 3_000
        : false,
  });
  const result = status.data ?? attempt?.result;

  useEffect(() => {
    if (result && result.status !== 'pending')
      void client.invalidateQueries({
        queryKey: ['admin-data', 'resolutions', actor],
      });
  }, [actor, client, result?.status, result?.txHash]);

  async function submit(preview: Preview) {
    const result = await adminApi('submitResolution', {
      body: { input: preview.params, confirmation: preview.confirmation },
    });
    setAttempt({ preview, result });
  }

  const groups = [
    'awaiting_resolution',
    'dispute',
    'awaiting_finalisation',
  ] as const;

  return (
    <AdminSection
      title={t('resolutions')}
      controls={
        <AdminRefresh
          busy={list.isFetching}
          reload={() => void list.refetch()}
        />
      }
    >
      <AdminError error={list.error} />
      {list.isPending && <AdminLoading />}
      {result && (
        <div className="admin-feedback" role="status">
          <strong>{t(result.status)}</strong>
          {result.txHash && (
            <p>
              <a
                href={`${arcscan}/tx/${result.txHash}`}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                <code>{result.txHash}</code>
              </a>
            </p>
          )}
          {result.disputeWindowEndsAt && (
            <p>
              {t('windowEnds')} ·{' '}
              {formatDate(result.disputeWindowEndsAt, locale)} UTC
            </p>
          )}
        </div>
      )}
      <AdminError error={status.error} />
      {list.data &&
        groups.map((group) => {
          const markets = list.data.items.filter(
            ({ status }) => status === group,
          );
          return (
            <div key={group} className="admin-decision-group">
              <h3>{t(group)}</h3>
              {markets.length === 0 && (
                <p className="small-copy">{t('emptyResolutions')}</p>
              )}
              {markets.map((market) => (
                <DecisionForm
                  key={market.market}
                  market={market}
                  disabled={result?.status === 'pending'}
                  submit={submit}
                />
              ))}
            </div>
          );
        })}
    </AdminSection>
  );
}
