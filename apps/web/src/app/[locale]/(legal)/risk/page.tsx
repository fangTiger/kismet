import { getTranslations } from 'next-intl/server';
import { Link } from '../../../../i18n/navigation';

export async function generateMetadata() {
  const t = await getTranslations('Compliance');
  return { title: t('risk') };
}

export default async function RiskPage() {
  const t = await getTranslations('Compliance');
  return (
    <article className="surface legal-document">
      <h1>{t('risk')}</h1>
      <p>{t('testnetRisk')}</p>
      <p>{t('marketRisk')}</p>
      <p>{t('settlementRisk')}</p>
      <Link className="underline" href="/terms">
        {t('terms')}
      </Link>
    </article>
  );
}
