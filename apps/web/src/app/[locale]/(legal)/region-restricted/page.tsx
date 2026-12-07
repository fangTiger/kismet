import { getTranslations } from 'next-intl/server';
import { Link } from '../../../../i18n/navigation';
import type { Locale } from '../../../../i18n/routing';

type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Compliance' });
  return { title: t('regionTitle'), robots: { index: false, follow: false } };
}

export default async function RestrictedPage({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'Compliance' });
  return (
    <article className="surface legal-document">
      <p className="small-copy">Kismet</p>
      <h1>{t('regionTitle')}</h1>
      <p>{t('regionBody')}</p>
      <Link
        href="/region-restricted"
        locale={locale === 'zh' ? 'en' : 'zh'}
        className="underline"
      >
        {locale === 'zh' ? 'English' : '中文'}
      </Link>
    </article>
  );
}
