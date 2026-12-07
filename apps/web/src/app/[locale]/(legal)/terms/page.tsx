import { getLocale, getTranslations } from 'next-intl/server';
import { Link } from '../../../../i18n/navigation';
import {
  readOfficialTerms,
  readPublishedTerms,
} from '../../../../server/users/terms';

export async function generateMetadata() {
  const t = await getTranslations('Compliance');
  return { title: t('terms') };
}

export default async function TermsPage() {
  const [locale, t] = await Promise.all([
    getLocale(),
    getTranslations('Compliance'),
  ]);
  const published = readPublishedTerms();
  const official = readOfficialTerms();
  const [title, ...sections] = published[locale].split('\n\n');
  return (
    <article className="surface legal-document">
      <h1>{title.replace(/^# /, '')}</h1>
      <p className="small-copy">
        {t('termsVersion', { version: published.version })} ·{' '}
        <code>{published.contentHash}</code>
      </p>
      {(official?.version !== published.version ||
        official.contentHash !== published.contentHash) && (
        <p role="status">{t('termsMismatch')}</p>
      )}
      {sections.map((section) =>
        section.startsWith('## ') ? (
          <h2 key={section}>{section.slice(3)}</h2>
        ) : (
          <p key={section}>{section}</p>
        ),
      )}
      <Link className="underline" href="/risk">
        {t('risk')}
      </Link>
    </article>
  );
}
