import { getTranslations } from 'next-intl/server';
import {
  ShareActions,
  SharePreview,
} from '../../../../../components/social/share-card';
import { Link } from '../../../../../i18n/navigation';
import { maskWallet, xpSharePaths } from '../../../../../lib/share';
import {
  loadXpShare,
  shareLocale,
  shareMetadata,
  xpShareSelection,
} from '../../../../../server/social/data';

type Props = {
  params: Promise<{ locale: string; address: string }>;
  searchParams: Promise<{
    scope?: string | string[];
    week?: string | string[];
  }>;
};

async function shareProps({ params, searchParams }: Props) {
  const route = await params;
  const locale = shareLocale(route.locale);
  const { address, scope, week } = xpShareSelection(
    route.address,
    await searchParams,
  );
  const t = await getTranslations({ locale, namespace: 'Xp' });
  const paths = xpSharePaths(locale, address, { scope, week });
  return { locale, address, scope, week, t, paths };
}

export async function generateMetadata(props: Props) {
  const { locale, address, scope, week, t, paths } = await shareProps(props);
  const entry = await loadXpShare(address, scope, week);
  return shareMetadata(
    locale,
    paths,
    t('shareTitle', { address: entry?.address ?? maskWallet(address) }),
    t('notice'),
  );
}

export default async function XpSharePage(props: Props) {
  const { address, scope, week, t, paths } = await shareProps(props);
  const entry = await loadXpShare(address, scope, week);
  const display = entry?.address ?? maskWallet(address);
  return (
    <section className="xp-shared surface">
      <h1>{t('shareTitle', { address: display })}</h1>
      <p className="small-copy">{t('notice')}</p>
      <SharePreview image={paths.image} eager />
      <ShareActions
        paths={paths}
        caption={t('shareCaption', {
          address: display,
          xp: entry?.totalXp ?? '0',
        })}
        filename="kismet-xp.png"
      />
      <Link className="text-link" href="/xp#rankings">
        {t('backToRankings')}
      </Link>
    </section>
  );
}
