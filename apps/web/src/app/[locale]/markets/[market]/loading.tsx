import { getTranslations } from 'next-intl/server';

export default async function Loading() {
  const t = await getTranslations('Markets');
  return (
    <div className="detail-skeleton" role="status" aria-label={t('loading')}>
      <div className="surface market-skeleton" aria-hidden="true">
        <div />
        <div />
        <div />
      </div>
      <div className="surface market-skeleton" aria-hidden="true">
        <div />
        <div />
        <div />
        <div />
      </div>
    </div>
  );
}
