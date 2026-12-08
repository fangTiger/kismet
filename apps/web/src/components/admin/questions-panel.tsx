'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { questionInputSchema } from 'kismet-api';
import { OT_DECIMALS, USDC_DECIMALS } from 'kismet-sdk';
import { formatUnits, parseUnits } from 'viem';
import { Button } from '../ui/button';
import { localInput, utcInput } from './question-time';
import { adminApi, type AdminInput, type AdminResult } from './api';
import {
  AdminError,
  AdminLoading,
  AdminRefresh,
  AdminSection,
  useAdminQuery,
} from './shared';

type Question = AdminResult<'question'>;
type Draft = AdminInput<'createQuestion'>;
type Field = keyof Draft;
const locales = ['zh', 'en'] as const;

function units(input: string, precision: number) {
  const value = input.trim();
  return /^\d+(?:\.\d+)?$/.test(value) &&
    (value.split('.')[1]?.length ?? 0) <= precision
    ? parseUnits(value, precision).toString()
    : '';
}

function createDraft(question?: Question): Draft {
  if (question) {
    return {
      chainTitle: question.chainTitle,
      title: question.title,
      outcomes: question.outcomes,
      category: question.category,
      imageUri: question.imageUri ?? '',
      opensAt: localInput(question.opensAt),
      closesAt: localInput(question.closesAt),
      evidenceRequirements: question.evidenceRequirements,
      otSeed: formatUnits(BigInt(question.otSeed), OT_DECIMALS),
      maxSeedSpend: formatUnits(BigInt(question.maxSeedSpend), USDC_DECIMALS),
      status: question.status === 'scheduled' ? 'scheduled' : 'draft',
    };
  }
  return {
    chainTitle: '',
    title: { zh: '', en: '' },
    outcomes: [
      { zh: '', en: '' },
      { zh: '', en: '' },
    ],
    category: '',
    imageUri: '',
    opensAt: '',
    closesAt: '',
    evidenceRequirements: '',
    otSeed: '',
    maxSeedSpend: '',
    status: 'draft',
  };
}

function QuestionEditor({
  question,
  done,
}: {
  question?: Question;
  done: () => void;
}) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [draft, setDraft] = useState(() => createDraft(question));
  const [invalid, setInvalid] = useState<Field[]>([]);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const lock = useRef(false);

  function change<K extends Field>(field: K, value: Draft[K]) {
    setDraft((prior) => ({ ...prior, [field]: value }));
    setInvalid((prior) => prior.filter((entry) => entry !== field));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (lock.current) return;
    setError(undefined);
    const body = {
      ...draft,
      opensAt: utcInput(draft.opensAt, question?.opensAt),
      closesAt: utcInput(draft.closesAt, question?.closesAt),
      otSeed: units(draft.otSeed, OT_DECIMALS),
      maxSeedSpend: units(draft.maxSeedSpend, USDC_DECIMALS),
    };
    const result = questionInputSchema.safeParse(body);
    if (!result.success) {
      setInvalid([
        ...new Set(result.error.issues.map(({ path }) => path[0] as Field)),
      ]);
      return;
    }
    if (
      result.data.closesAt <= result.data.opensAt ||
      (body.status === 'scheduled' && result.data.opensAt <= new Date())
    ) {
      setInvalid(['opensAt', 'closesAt']);
      return;
    }

    lock.current = true;
    setSaving(true);
    try {
      if (question) await adminApi('updateQuestion', { id: question.id, body });
      else await adminApi('createQuestion', { body });
      done();
    } catch (cause) {
      setError(cause);
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  function textField(
    field:
      | 'chainTitle'
      | 'category'
      | 'imageUri'
      | 'otSeed'
      | 'maxSeedSpend'
      | 'opensAt'
      | 'closesAt',
  ) {
    const time = field === 'opensAt' || field === 'closesAt';
    return (
      <label key={field} className="admin-field">
        {t(field)}
        <input
          type={time ? 'datetime-local' : field === 'imageUri' ? 'url' : 'text'}
          step={time ? 1 : undefined}
          inputMode={
            field === 'otSeed' || field === 'maxSeedSpend'
              ? 'decimal'
              : undefined
          }
          aria-invalid={invalid.includes(field)}
          value={draft[field]}
          onChange={(event) => change(field, event.target.value)}
        />
      </label>
    );
  }

  return (
    <form onSubmit={save} className="admin-editor" noValidate>
      <fieldset disabled={saving} className="admin-form-grid">
        {textField('chainTitle')}
        {textField('category')}
        {textField('imageUri')}
        {locales.map((lang) => (
          <label key={lang} className="admin-field">
            {t(lang === 'zh' ? 'titleZh' : 'titleEn')}
            <input
              aria-invalid={invalid.includes('title')}
              value={draft.title[lang]}
              onChange={(event) =>
                change('title', { ...draft.title, [lang]: event.target.value })
              }
            />
          </label>
        ))}
        {textField('opensAt')}
        {textField('closesAt')}
        {textField('otSeed')}
        {textField('maxSeedSpend')}
        <label className="admin-field">
          {t('status')}
          <select
            value={draft.status}
            onChange={(event) =>
              change(
                'status',
                event.target.value === 'scheduled' ? 'scheduled' : 'draft',
              )
            }
          >
            <option value="draft">{t('draft')}</option>
            <option value="scheduled">{t('scheduled')}</option>
          </select>
        </label>
        <label className="admin-field admin-wide">
          {t('evidenceRequirements')}
          <textarea
            aria-invalid={invalid.includes('evidenceRequirements')}
            rows={3}
            value={draft.evidenceRequirements}
            onChange={(event) =>
              change('evidenceRequirements', event.target.value)
            }
          />
        </label>
        <div className="admin-wide admin-outcomes">
          {draft.outcomes.map((outcome, index) => (
            <div key={index} className="admin-outcome-row">
              {locales.map((lang) => (
                <label key={lang} className="admin-field">
                  {t(lang === 'zh' ? 'outcomeZh' : 'outcomeEn', {
                    index: index + 1,
                  })}
                  <input
                    aria-invalid={invalid.includes('outcomes')}
                    value={outcome[lang]}
                    onChange={(event) =>
                      change(
                        'outcomes',
                        draft.outcomes.map((item, position) =>
                          position === index
                            ? { ...item, [lang]: event.target.value }
                            : item,
                        ),
                      )
                    }
                  />
                </label>
              ))}
              <Button
                type="button"
                variant="outline"
                disabled={draft.outcomes.length <= 2}
                aria-label={t('removeOutcome', { index: index + 1 })}
                onClick={() =>
                  change(
                    'outcomes',
                    draft.outcomes.filter((_, position) => position !== index),
                  )
                }
              >
                −
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            disabled={draft.outcomes.length >= 32}
            onClick={() =>
              change('outcomes', [...draft.outcomes, { zh: '', en: '' }])
            }
          >
            {t('addOutcome')}
          </Button>
        </div>
      </fieldset>
      {invalid.length > 0 && (
        <ul className="admin-feedback" role="alert">
          {invalid.map((field) => (
            <li key={field}>{t(`validationFields.${field}`)}</li>
          ))}
        </ul>
      )}
      <AdminError error={error} />
      {preview && (
        <article className="surface market-card admin-question-preview">
          <p className="small-copy">{draft.category || t('category')}</p>
          <h3 className="card-title">
            {draft.title[locale] || draft.chainTitle || t('previewQuestion')}
          </h3>
          <ul>
            {draft.outcomes.map((outcome, index) => (
              <li key={index}>
                {outcome[locale] || t('unnamedOutcome', { index: index + 1 })}
              </li>
            ))}
          </ul>
          {draft.evidenceRequirements && (
            <p className="small-copy">{draft.evidenceRequirements}</p>
          )}
        </article>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          {t('previewQuestion')}
        </Button>
        <Button type="submit" disabled={saving}>
          {t(saving ? 'loading' : 'save')}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

export function QuestionsPanel({ actor }: { actor: string }) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [editor, setEditor] = useState<Question | 'new'>();
  const [filter, setFilter] = useState<Question['status'] | ''>('');
  const query = useAdminQuery(
    ['questions', actor],
    () => adminApi('questions'),
    15_000,
  );
  const items = query.data?.items.filter(
    ({ status }) => !filter || filter === status,
  );
  const statuses = ['draft', 'scheduled', 'opened', 'failed'] as const;
  return (
    <>
      <AdminSection
        title={t('questions')}
        controls={
          <div className="flex flex-wrap gap-2">
            <AdminRefresh
              busy={query.isFetching}
              reload={() => void query.refetch()}
            />
            <Button onClick={() => setEditor('new')}>{t('newQuestion')}</Button>
          </div>
        }
      >
        <label className="admin-field admin-filter">
          {t('status')}
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value as typeof filter)}
          >
            <option value="">{t('allStatuses')}</option>
            {statuses.map((status) => (
              <option key={status} value={status}>
                {t(status)}
              </option>
            ))}
          </select>
        </label>
        <AdminError error={query.error} />
        {query.isPending && <AdminLoading />}
        {items?.length === 0 && <p>{t('emptyQuestions')}</p>}
        {Boolean(items?.length) && (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('question')}</th>
                  <th>{t('status')}</th>
                  <th>{t('opensAt')}</th>
                  <th>{t('market')}</th>
                  <th>{t('txHash')}</th>
                  <th>{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {items?.map((question) => (
                  <tr key={question.id}>
                    <th scope="row">
                      {question.title[locale]}
                      <small>{question.category}</small>
                    </th>
                    <td>{t(question.status)}</td>
                    <td>
                      <time dateTime={question.opensAt}>
                        {question.opensAt}
                      </time>
                    </td>
                    <td>
                      <code>{question.market ?? '—'}</code>
                    </td>
                    <td>
                      <code>{question.txHash ?? '—'}</code>
                    </td>
                    <td>
                      {question.status !== 'opened' && (
                        <Button
                          variant="outline"
                          onClick={() => setEditor(question)}
                        >
                          {t('edit')}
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
      {editor && (
        <AdminSection
          title={t(editor === 'new' ? 'newQuestion' : 'editQuestion')}
        >
          <QuestionEditor
            key={editor === 'new' ? 'new' : editor.id}
            question={editor === 'new' ? undefined : editor}
            done={() => {
              setEditor(undefined);
              void query.refetch();
            }}
          />
        </AdminSection>
      )}
    </>
  );
}
