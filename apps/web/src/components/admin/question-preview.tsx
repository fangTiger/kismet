'use client';

import { allowedMarketImage } from 'kismet-api';
import { useLocale, useTranslations } from 'next-intl';
import { MarketIcon } from '../market/market-visuals';

export function QuestionPreview({
  title,
  chainTitle,
  outcomes,
  category,
  imageUri,
  evidenceRequirements,
}: {
  title: { zh: string; en: string };
  chainTitle: string;
  outcomes: { zh: string; en: string }[];
  category: string;
  imageUri?: string;
  evidenceRequirements: string;
}) {
  const t = useTranslations('Admin');
  const locale = useLocale();
  const display = title[locale] || chainTitle || t('previewQuestion');
  const secondary = title[locale === 'zh' ? 'en' : 'zh'];
  return (
    <article className="surface market-card admin-question-preview">
      <div className="flex items-center gap-3">
        <MarketIcon
          title={display}
          category={category}
          uri={allowedMarketImage(imageUri ?? '') ?? ''}
        />
        <div>
          <p className="small-copy">{category || t('category')}</p>
          <h3 className="card-title">{display}</h3>
          {secondary && <p className="small-copy">{secondary}</p>}
        </div>
      </div>
      <ul>
        {outcomes.map((outcome, index) => (
          <li key={index}>
            {outcome[locale] || t('unnamedOutcome', { index: index + 1 })}
            {outcome.zh && outcome.en && outcome.zh !== outcome.en && (
              <small className="small-copy">
                {' '}
                · {outcome[locale === 'zh' ? 'en' : 'zh']}
              </small>
            )}
          </li>
        ))}
      </ul>
      {evidenceRequirements && (
        <p className="small-copy">{evidenceRequirements}</p>
      )}
    </article>
  );
}
