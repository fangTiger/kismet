'use client';

import { QUESTION_BATCH_LIMIT, questionInputSchema } from 'kismet-api';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import {
  buildQuestionTemplate,
  templateFields,
  templateKinds,
  type TemplateData,
  type TemplateKind,
} from '../../lib/question-templates';
import { Button } from '../ui/button';
import type { AdminInput } from './api';
import { QuestionPreview } from './question-preview';

type Content = NonNullable<ReturnType<typeof buildQuestionTemplate>>;
type Draft = AdminInput<'createQuestion'>;

export function QuestionTemplateForm({
  apply,
  buildRow,
  openBatch,
}: {
  apply: (content: Content) => void;
  buildRow: (content: Content, date: string | undefined) => Draft;
  openBatch: (rows: Draft[]) => void;
}) {
  const t = useTranslations('Admin');
  const [template, setTemplate] = useState<TemplateData>({ kind: 'threshold' });
  const [extraDates, setExtraDates] = useState('');
  const [extraThresholds, setExtraThresholds] = useState('');
  const [batchError, setBatchError] = useState<
    'invalidBatch' | 'invalidDefaults'
  >();
  const content = buildQuestionTemplate(template);
  const timed = template.kind !== 'choice';
  const threshold = template.kind === 'threshold';

  function batch() {
    const list = (values: string) =>
      values
        .split(/[\n,]+/)
        .map((value) => value.trim())
        .filter(Boolean);
    const dates = [...new Set([template.date, ...list(extraDates)])];
    const values = [...new Set([template.threshold, ...list(extraThresholds)])];
    if (dates.length * values.length > QUESTION_BATCH_LIMIT) {
      setBatchError('invalidBatch');
      return;
    }
    const variants = dates
      .flatMap((date) =>
        values.map((amount) => ({ ...template, date, threshold: amount })),
      )
      .map((variant) => ({
        date: variant.date,
        content: buildQuestionTemplate(variant),
      }));
    const rows = variants.flatMap(({ date, content: item }) =>
      item ? [buildRow(item, date)] : [],
    );
    if (rows.length !== variants.length) {
      setBatchError('invalidBatch');
    } else if (
      rows.some(
        (row) =>
          !questionInputSchema.safeParse({ ...row, status: 'draft' }).success,
      )
    ) {
      setBatchError('invalidDefaults');
    } else {
      setBatchError(undefined);
      openBatch(rows);
    }
  }

  return (
    <div className="admin-editor">
      <div className="admin-form-grid">
        <label className="admin-field">
          {t('templates.label')}
          <select
            value={template.kind}
            onChange={(event) => {
              setTemplate({
                kind: event.target.value as TemplateKind,
                count: '4',
              });
              setExtraDates('');
              setExtraThresholds('');
              setBatchError(undefined);
            }}
          >
            {templateKinds.map((kind) => (
              <option key={kind} value={kind}>
                {t(`templates.kinds.${kind}`)}
              </option>
            ))}
          </select>
        </label>
        {templateFields[template.kind].map((field) => {
          if (field === 'maximum' && template.count === '2') return null;
          return (
            <label
              key={field}
              className={
                field === 'choices' ? 'admin-field admin-wide' : 'admin-field'
              }
            >
              {t(`templates.fields.${field}`)}
              {field === 'choices' ? (
                <textarea
                  rows={4}
                  value={template.choices ?? ''}
                  placeholder={t('templates.choicesExample')}
                  onChange={(event) =>
                    setTemplate({ ...template, choices: event.target.value })
                  }
                />
              ) : field === 'count' ? (
                <select
                  value={template.count ?? '4'}
                  onChange={(event) =>
                    setTemplate({ ...template, count: event.target.value })
                  }
                >
                  {Array.from({ length: 7 }, (_, index) => index + 2).map(
                    (value) => (
                      <option key={value}>{value}</option>
                    ),
                  )}
                </select>
              ) : (
                <input
                  type={field === 'date' ? 'date' : 'text'}
                  value={template[field] ?? ''}
                  onChange={(event) =>
                    setTemplate({ ...template, [field]: event.target.value })
                  }
                />
              )}
            </label>
          );
        })}
        {timed && (
          <label className="admin-field">
            {t('templates.extraDates')}
            <textarea
              rows={2}
              value={extraDates}
              onChange={(event) => setExtraDates(event.target.value)}
              placeholder="2030-01-05, 2030-01-07"
            />
          </label>
        )}
        {threshold && (
          <label className="admin-field">
            {t('templates.extraThresholds')}
            <textarea
              rows={2}
              value={extraThresholds}
              onChange={(event) => setExtraThresholds(event.target.value)}
              placeholder="3000, 3500"
            />
          </label>
        )}
      </div>
      {content && <QuestionPreview {...content} />}
      {batchError && (
        <p className="admin-feedback" role="alert">
          {t(`templates.${batchError}`)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={!content}
          onClick={() => content && apply(content)}
        >
          {t('templates.apply')}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!content}
          onClick={batch}
        >
          {t('templates.generate')}
        </Button>
      </div>
      <p className="small-copy">{t('templates.batchDefaults')}</p>
    </div>
  );
}
