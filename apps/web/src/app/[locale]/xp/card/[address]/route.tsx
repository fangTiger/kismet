import { getTranslations } from 'next-intl/server';
import { CardStat, socialCard } from '../../../../../server/social/card';
import {
  loadXpShare,
  shareLocale,
  xpShareSelection,
} from '../../../../../server/social/data';
import { maskWallet } from '../../../../../lib/share';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ locale: string; address: string }> },
) {
  const route = await params;
  const locale = shareLocale(route.locale);
  const search = new URL(request.url).searchParams;
  const { address, scope, week } = xpShareSelection(route.address, {
    scope: search.get('scope') ?? undefined,
    week: search.get('week') ?? undefined,
  });
  const [entry, t] = await Promise.all([
    loadXpShare(address, scope, week),
    getTranslations({ locale, namespace: 'Xp' }),
  ]);
  const number = new Intl.NumberFormat(locale);
  const delta = new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' });
  return socialCard({
    label: t('title'),
    title: entry?.address ?? maskWallet(address),
    hero: `${number.format(BigInt(entry?.totalXp ?? '0'))} XP`,
    footer: t('cardNotice'),
    children: (
      <>
        <CardStat
          label={t('rank')}
          value={entry ? `#${number.format(entry.rank)}` : '—'}
        />
        <CardStat
          label={t('weeklyChange')}
          value={
            entry?.weekDelta == null
              ? '—'
              : delta.format(BigInt(entry.weekDelta))
          }
        />
        <CardStat
          label={t('scope')}
          value={scope === 'total' ? t('totalWithEstimate') : t('weekly')}
        />
      </>
    ),
  });
}
