import { ArrowLeft, MapPinOff } from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import { Button } from '../../components/ui/button';
import { Link } from '../../i18n/navigation';

export default async function NotFound() {
  const [t, markets] = await Promise.all([
    getTranslations('Errors'),
    getTranslations('Markets'),
  ]);
  return (
    <section className="surface empty-state page-state">
      <MapPinOff aria-hidden="true" className="empty-icon" />
      <h1>{t('missing')}</h1>
      <p>{t('missingDescription')}</p>
      <Button asChild variant="outline">
        <Link href="/">
          <ArrowLeft aria-hidden="true" className="size-4" />
          {markets('back')}
        </Link>
      </Button>
    </section>
  );
}
