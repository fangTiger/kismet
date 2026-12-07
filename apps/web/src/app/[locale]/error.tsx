'use client';

import { AlertCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '../../components/ui/button';
import { Link } from '../../i18n/navigation';

export default function ErrorBoundary({
  unstable_retry,
}: {
  unstable_retry: () => void;
}) {
  const t = useTranslations('Errors');
  const markets = useTranslations('Markets');
  return (
    <section className="surface empty-state page-state">
      <AlertCircle aria-hidden="true" className="empty-icon" />
      <h1>{t('error')}</h1>
      <p>{t('description')}</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={unstable_retry}>{markets('retry')}</Button>
        <Button asChild variant="outline">
          <Link href="/">{markets('back')}</Link>
        </Button>
      </div>
    </section>
  );
}
