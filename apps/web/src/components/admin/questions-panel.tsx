'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useRef, useState, type FormEvent } from 'react';
import { QUESTION_BATCH_LIMIT, questionInputSchema } from 'kismet-api';
import { OT_DECIMALS, USDC_DECIMALS } from 'kismet-sdk';
import { formatUnits, parseUnits } from 'viem';
import { Button } from '../ui/button';
import { QuestionBatchPanel } from './question-batch-panel';
import { QuestionImageInput } from './question-image-input';
import { QuestionPreview } from './question-preview';
import { QuestionTemplateForm } from './question-template-form';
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
  actor,
  openBatch,
  done,
}: {
  question?: Question;
  actor: string;
  openBatch: (rows: Draft[]) => void;
  done: () => void;
}) {
  const t = useTranslations('Admin');
  const [draft, setDraft] = useState(() => createDraft(question));
  const [invalid, setInvalid] = useState<Field[]>([]);
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [showTemplate, setShowTemplate] = useState(false);
  const lock = useRef(false);

  function change<K extends Field>(field: K, value: Draft[K]) {
    setDraft((prior) => ({ ...prior, [field]: value }));
    setInvalid((prior) => prior.filter((entry) => entry !== field));
  }

  function payload(value: Draft) {
    return {
      ...value,
      opensAt: utcInput(value.opensAt, question?.opensAt),
      closesAt: utcInput(value.closesAt, question?.closesAt),
      otSeed: units(value.otSeed, OT_DECIMALS),
      maxSeedSpend: units(value.maxSeedSpend, USDC_DECIMALS),
    };
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (lock.current || uploading) return;
    setError(undefined);
    const body = payload(draft);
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
      {!question && (
        <div>
          <Button
            type="button"
            variant="outline"
            aria-expanded={showTemplate}
            onClick={() => setShowTemplate(!showTemplate)}
          >
            {t('templates.label')}
          </Button>
        </div>
      )}
      {!question && showTemplate && (
        <QuestionTemplateForm
          apply={(content) => {
            setDraft((prior) => ({ ...prior, ...content }));
            setInvalid([]);
            setPreview(true);
            setShowTemplate(false);
          }}
          buildRow={(content, date) => {
            const body = payload({ ...draft, ...content });
            return {
              ...body,
              closesAt: body.closesAt || (date ? `${date}T23:59:59Z` : ''),
            };
          }}
          openBatch={openBatch}
        />
      )}
      <fieldset disabled={saving} className="admin-form-grid">
        {textField('chainTitle')}
        {textField('category')}
        {textField('imageUri')}
        <QuestionImageInput
          actor={actor}
          onChange={(uri) => change('imageUri', uri)}
          onBusy={setUploading}
        />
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
      {preview && <QuestionPreview {...draft} />}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          aria-expanded={preview}
          onClick={() => setPreview(!preview)}
        >
          {t('previewQuestion')}
        </Button>
        <Button type="submit" disabled={saving || uploading}>
          {t(saving ? 'loading' : 'save')}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

const statuses = ['draft', 'scheduled', 'opened', 'failed'] as const;
const pageSize = 25;
type Action = AdminInput<'actOnQuestions'>['action'];
const actions: Action[] = ['scheduled', 'draft', 'delete', 'copy'];

export function QuestionsPanel({ actor }: { actor: string }) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const [editor, setEditor] = useState<Question | 'new'>();
  const [batch, setBatch] = useState<Draft[]>();
  const [filters, setFilters] = useState({
    status: '',
    category: '',
    opensFrom: '',
    opensTo: '',
    sort: 'newest',
  });
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string[]>([]);
  const [action, setAction] = useState<Action>('scheduled');
  const [confirm, setConfirm] = useState(false);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState(0);
  const [error, setError] = useState<unknown>();
  const params = Object.fromEntries(
    Object.entries({
      ...filters,
      opensFrom: utcInput(filters.opensFrom),
      opensTo: utcInput(filters.opensTo),
      page: String(page),
      pageSize: String(pageSize),
    }).filter(([, value]) => value),
  );
  const query = useAdminQuery(
    ['questions', actor, params],
    () => adminApi('questions', { query: params }),
    15_000,
  );
  const items = query.data?.items ?? [];
  const pages = Math.max(1, Math.ceil((query.data?.total ?? 0) / pageSize));
  const pageIds = items.map(({ id }) => id);
  const allSelected =
    pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  const pageSelectionFits =
    new Set([...selected, ...pageIds]).size <= QUESTION_BATCH_LIMIT;

  function filter(name: keyof typeof filters, value: string) {
    setFilters({ ...filters, [name]: value });
    setPage(1);
    setSelected([]);
    setConfirm(false);
  }

  function openBatch(rows: Draft[]) {
    setBatch(rows);
  }

  async function applyAction() {
    setWorking(true);
    setError(undefined);
    setFeedback(0);
    try {
      const result = await adminApi('actOnQuestions', {
        body: { action, ids: selected },
      });
      setSelected([]);
      setConfirm(false);
      setFeedback(result.ids.length);
      if (page > 1) setPage(1);
      else void query.refetch();
    } catch (cause) {
      setError(cause);
      setConfirm(false);
      void query.refetch();
    } finally {
      setWorking(false);
    }
  }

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
            <Button
              variant="outline"
              onClick={() => (batch ? setBatch(undefined) : openBatch([]))}
            >
              {t('batch.title')}
            </Button>
            <Button
              onClick={() => {
                setBatch(undefined);
                setEditor('new');
              }}
            >
              {t('newQuestion')}
            </Button>
          </div>
        }
      >
        <div className="admin-form-grid">
          <label className="admin-field">
            {t('status')}
            <select
              value={filters.status}
              onChange={(event) => filter('status', event.target.value)}
            >
              <option value="">{t('allStatuses')}</option>
              {statuses.map((status) => (
                <option key={status} value={status}>
                  {t(status)}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            {t('category')}
            <select
              value={filters.category}
              onChange={(event) => filter('category', event.target.value)}
            >
              <option value="">{t('batch.allCategories')}</option>
              {[
                ...new Set(
                  [...(query.data?.categories ?? []), filters.category].filter(
                    Boolean,
                  ),
                ),
              ].map((category) => (
                <option key={category} value={category}>
                  {category}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            {t('batch.openFrom')}
            <input
              type="datetime-local"
              step={1}
              value={filters.opensFrom}
              onChange={(event) => filter('opensFrom', event.target.value)}
            />
          </label>
          <label className="admin-field">
            {t('batch.openTo')}
            <input
              type="datetime-local"
              step={1}
              value={filters.opensTo}
              onChange={(event) => filter('opensTo', event.target.value)}
            />
          </label>
          <label className="admin-field">
            {t('batch.sort')}
            <select
              value={filters.sort}
              onChange={(event) => filter('sort', event.target.value)}
            >
              {(['newest', 'opensAsc', 'opensDesc'] as const).map((sort) => (
                <option value={sort} key={sort}>
                  {t(`batch.${sort}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {selected.length > 0 && (
          <div className="flex flex-wrap items-end gap-2">
            <span>{t('batch.selected', { count: selected.length })}</span>
            <label className="admin-field">
              {t('batch.action')}
              <select
                value={action}
                disabled={working || confirm}
                onChange={(event) => setAction(event.target.value as Action)}
              >
                {actions.map((value) => (
                  <option key={value} value={value}>
                    {t(`batch.actions.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={working || confirm}
              onClick={() => setConfirm(true)}
            >
              {t('batch.reviewAction')}
            </Button>
            <Button
              variant="ghost"
              disabled={working}
              onClick={() => {
                setSelected([]);
                setConfirm(false);
              }}
            >
              {t('batch.clearSelection')}
            </Button>
          </div>
        )}
        {confirm && (
          <div
            className="flex flex-wrap items-end gap-2"
            role="group"
            aria-label={t('batch.reviewAction')}
          >
            <span>
              {t('batch.actionConfirmation', {
                action: t(`batch.actions.${action}`),
                count: selected.length,
              })}
            </span>
            <Button disabled={working} onClick={() => void applyAction()}>
              {t('batch.confirmAction')}
            </Button>
            <Button
              variant="ghost"
              disabled={working}
              onClick={() => setConfirm(false)}
            >
              {t('cancel')}
            </Button>
          </div>
        )}
        {feedback > 0 && (
          <p role="status">{t('batch.actionDone', { count: feedback })}</p>
        )}
        <AdminError error={error ?? query.error} />
        {query.isPending && <AdminLoading />}
        {query.data && !items.length && <p>{t('emptyQuestions')}</p>}
        {items.length > 0 && (
          <div className="admin-table-wrap">
            <table className="admin-table admin-question-bank">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      aria-label={t('batch.selectPage')}
                      checked={allSelected}
                      disabled={
                        working ||
                        confirm ||
                        (!allSelected && !pageSelectionFits)
                      }
                      onChange={() =>
                        setSelected(
                          allSelected
                            ? selected.filter((id) => !pageIds.includes(id))
                            : [...new Set([...selected, ...pageIds])],
                        )
                      }
                    />
                  </th>
                  <th className="admin-question-title">{t('question')}</th>
                  <th>{t('status')}</th>
                  <th>{t('opensAt')}</th>
                  <th>{t('market')}</th>
                  <th>{t('txHash')}</th>
                  <th>{t('actions')}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((question) => (
                  <tr key={question.id}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={t('batch.selectQuestion', {
                          title: question.title[locale],
                        })}
                        checked={selected.includes(question.id)}
                        disabled={
                          working ||
                          confirm ||
                          (selected.length >= QUESTION_BATCH_LIMIT &&
                            !selected.includes(question.id))
                        }
                        onChange={({ target }) =>
                          setSelected(
                            target.checked
                              ? [...selected, question.id]
                              : selected.filter((id) => id !== question.id),
                          )
                        }
                      />
                    </td>
                    <th scope="row">
                      {question.title[locale]}
                      <small>{question.category}</small>
                    </th>
                    <td className="admin-question-status">
                      {t(question.status)}
                    </td>
                    <td>
                      <time
                        className="admin-question-opening"
                        dateTime={question.opensAt}
                      >
                        {question.opensAt}
                      </time>
                    </td>
                    <td>
                      <code
                        className="admin-question-hash"
                        title={question.market ?? undefined}
                      >
                        {question.market ?? '—'}
                      </code>
                    </td>
                    <td>
                      <code
                        className="admin-question-hash"
                        title={question.txHash ?? undefined}
                      >
                        {question.txHash ?? '—'}
                      </code>
                    </td>
                    <td>
                      {question.status !== 'opened' && (
                        <Button
                          variant="outline"
                          onClick={() => {
                            setBatch(undefined);
                            setEditor(question);
                          }}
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
        {(pages > 1 || page > 1) && (
          <div
            className="flex flex-wrap items-end gap-2"
            aria-label={t('batch.pagination')}
          >
            <Button
              variant="outline"
              disabled={page <= 1 || query.isPending}
              onClick={() => setPage((prior) => prior - 1)}
            >
              {t('batch.previous')}
            </Button>
            <span>
              {t('batch.page', { page, pages, total: query.data?.total ?? 0 })}
            </span>
            <Button
              variant="outline"
              disabled={page >= pages || query.isPending}
              onClick={() => setPage((prior) => prior + 1)}
            >
              {t('batch.next')}
            </Button>
          </div>
        )}
      </AdminSection>
      {editor && (
        <div hidden={Boolean(batch)}>
          <AdminSection
            title={t(editor === 'new' ? 'newQuestion' : 'editQuestion')}
          >
            <QuestionEditor
              key={editor === 'new' ? 'new' : editor.id}
              actor={actor}
              question={editor === 'new' ? undefined : editor}
              openBatch={openBatch}
              done={() => {
                setEditor(undefined);
                void query.refetch();
              }}
            />
          </AdminSection>
        </div>
      )}
      {batch && (
        <AdminSection title={t('batch.title')}>
          <QuestionBatchPanel
            initial={batch}
            onImported={() => void query.refetch()}
            close={() => setBatch(undefined)}
          />
        </AdminSection>
      )}
    </>
  );
}
