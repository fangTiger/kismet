import { getTranslations } from 'next-intl/server';
import { formatMarketMoney, formatMultiple } from '../../../../../lib/format';
import { marketTitle, outcomeName } from '../../../../../lib/market-data';
import { loadMarketDetails } from '../../../../../server/browse/market-pages';
import { CardStat, socialCard } from '../../../../../server/social/card';
import { shareLocale } from '../../../../../server/social/data';

export const runtime = 'nodejs';

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ locale: string; market: string }> },
) {
  const { locale: rawLocale, market } = await params;
  const locale = shareLocale(rawLocale);
  const [{ details }, t, share] = await Promise.all([
    loadMarketDetails(market),
    getTranslations({ locale, namespace: 'Markets' }),
    getTranslations({ locale, namespace: 'Share' }),
  ]);
  const first = details.outcomes.reduce<
    (typeof details.outcomes)[number] | undefined
  >(
    (leader, row) =>
      !leader || BigInt(row.marketCap) > BigInt(leader.marketCap)
        ? row
        : leader,
    undefined,
  );
  const opens = details.status === 'upcoming';
  const seconds =
    Number(opens ? details.timestampStart : details.timestampEnd) -
    Math.floor(Date.now() / 1000);
  const remaining =
    seconds <= 0
      ? t('ended')
      : new Intl.NumberFormat(locale, {
          style: 'unit',
          unit: seconds >= 86400 ? 'day' : seconds >= 3600 ? 'hour' : 'minute',
          unitDisplay: 'short',
        }).format(
          Math.ceil(
            seconds / (seconds >= 86400 ? 86400 : seconds >= 3600 ? 3600 : 60),
          ),
        );
  return socialCard({
    label: t('title'),
    title: marketTitle(details, locale).slice(0, 150),
    footer: `${share('marketNotice')}${first ? ` · ${share('primaryOutcome', { outcome: outcomeName(first, locale).slice(0, 30) })}` : ''}`,
    children: (
      <>
        <CardStat
          label={t('marketCap')}
          value={first ? formatMarketMoney(first.marketCap, locale) : '—'}
        />
        <CardStat
          label={t('multiple')}
          value={formatMultiple(first?.potentialMultiple ?? null, locale)}
        />
        <CardStat label={t(opens ? 'opensIn' : 'closesIn')} value={remaining} />
      </>
    ),
  });
}
