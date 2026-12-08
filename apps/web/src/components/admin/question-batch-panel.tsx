'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useState } from 'react';
import { formatUsdc } from '../../lib/format';
import {
  parseQuestionImport,
  questionImportLimit,
  questionImportSample,
} from '../../lib/question-import';
import { Button } from '../ui/button';
import { adminApi, type AdminResult } from './api';
import { AdminError } from './shared';

type Preview = AdminResult<'previewQuestions'>;

function download(format: 'csv' | 'json') {
  const url = URL.createObjectURL(
    new Blob([questionImportSample(format)], {
      type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
    }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = `market-questions.${format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function QuestionBatchPanel({
  initial,
  onImported,
  close,
}: {
  initial: unknown[];
  onImported: () => void;
  close: () => void;
}) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [rows, setRows] = useState(initial);
  const [status, setStatus] = useState<'draft' | 'scheduled'>('draft');
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [invalidFile, setInvalidFile] = useState(false);
  const [error, setError] = useState<unknown>();
  const [imported, setImported] = useState(0);

  async function load(file: File) {
    setRows([]);
    setPreview(undefined);
    setImported(0);
    setInvalidFile(false);
    setError(undefined);
    setBusy(true);
    try {
      if (file.size > questionImportLimit || !/\.(csv|json)$/i.test(file.name))
        throw new Error();
      setRows(
        parseQuestionImport(
          await file.text(),
          /\.csv$/i.test(file.name) ? 'csv' : 'json',
        ),
      );
    } catch {
      setInvalidFile(true);
    } finally {
      setBusy(false);
    }
  }

  async function preflight() {
    setBusy(true);
    setPreview(undefined);
    setError(undefined);
    try {
      setPreview(
        await adminApi('previewQuestions', { body: { rows, status } }),
      );
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function submit(numbers: number[]) {
    setBusy(true);
    setError(undefined);
    const selected = new Set(numbers.map((number) => number - 1));
    try {
      const result = await adminApi('importQuestions', {
        body: { rows: rows.filter((_, index) => selected.has(index)), status },
      });
      const remaining = rows.filter((_, index) => !selected.has(index));
      setRows(remaining);
      setImported((count) => count + result.items.length);
      setPreview(
        remaining.length
          ? await adminApi('previewQuestions', {
              body: { rows: remaining, status },
            })
          : undefined,
      );
      onImported();
    } catch (cause) {
      setError(cause);
      setPreview(undefined);
      onImported();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-editor">
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => download('csv')}>
          {t('batch.downloadCsv')}
        </Button>
        <Button variant="outline" onClick={() => download('json')}>
          {t('batch.downloadJson')}
        </Button>
        <Button variant="ghost" disabled={busy} onClick={close}>
          {t('cancel')}
        </Button>
      </div>
      <p className="small-copy">{t('batch.fileHelp')}</p>
      <div className="admin-form-grid">
        <label className="admin-field">
          {t('batch.file')}
          <input
            type="file"
            accept=".csv,.json"
            disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (file) void load(file);
            }}
          />
        </label>
        <label className="admin-field">
          {t('batch.targetStatus')}
          <select
            value={status}
            disabled={busy}
            onChange={(event) => {
              setStatus(
                event.target.value === 'scheduled' ? 'scheduled' : 'draft',
              );
              setPreview(undefined);
            }}
          >
            <option value="draft">{t('draft')}</option>
            <option value="scheduled">{t('scheduled')}</option>
          </select>
        </label>
      </div>
      {rows.length > 0 && (
        <p>{t('batch.rowsLoaded', { count: rows.length })}</p>
      )}
      {imported > 0 && (
        <p role="status">{t('batch.imported', { count: imported })}</p>
      )}
      {invalidFile && (
        <p className="admin-feedback" role="alert">
          {t('batch.invalidFile')}
        </p>
      )}
      <AdminError error={error} />
      <div>
        <Button
          disabled={!rows.length || busy}
          onClick={() => void preflight()}
        >
          {t(busy ? 'loading' : 'batch.preflight')}
        </Button>
      </div>
      {preview && (
        <>
          <dl className="admin-form-grid" aria-live="polite">
            <div>
              <dt>{t('batch.budgetLabel')}</dt>
              <dd>{formatUsdc(preview.totalSeedSpend, locale)} USDC</dd>
            </div>
            <div>
              <dt>{t('batch.wallet')}</dt>
              <dd>
                {preview.balance === null
                  ? '—'
                  : `${formatUsdc(preview.balance, locale)} USDC`}
              </dd>
            </div>
          </dl>
          {preview.warnings.map((code) => (
            <p key={code} className="small-copy" role="status">
              {t(`batch.issues.${code}`)}
            </p>
          ))}
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('batch.row')}</th>
                  <th>{t('chainTitle')}</th>
                  <th>{t('batch.result')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.rows.map(({ number, title, errors, warnings }) => (
                  <tr key={number}>
                    <td>{number}</td>
                    <th scope="row">{title || '—'}</th>
                    <td>
                      {errors.length || warnings.length ? (
                        <ul>
                          {[...errors, ...warnings].map(({ code, field }) => (
                            <li key={`${code}:${field ?? ''}`}>
                              {field && t.has(`validationFields.${field}`)
                                ? t(`validationFields.${field}`)
                                : t(`batch.issues.${code}`)}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        t('batch.ready')
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={
                busy || preview.rows.some(({ errors }) => errors.length > 0)
              }
              onClick={() =>
                void submit(preview.rows.map(({ number }) => number))
              }
            >
              {t('batch.confirmAll')}
            </Button>
            {preview.groups.length > 0 &&
              preview.warnings.includes('budget') &&
              preview.groups.map((group) => (
                <Button
                  key={group[0]}
                  variant="outline"
                  disabled={busy}
                  onClick={() => void submit(group)}
                >
                  {t('batch.confirmGroup', { rows: group.join(', ') })}
                </Button>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
