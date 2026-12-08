import type { ReadQuery } from 'kismet-api';
import type { Locale } from '../i18n/routing';

type XpShare = Pick<ReadQuery<'leaderboard'>, 'scope' | 'week'>;

export function xpSharePaths(
  locale: Locale,
  address: string,
  { scope, week }: XpShare,
) {
  const query = new URLSearchParams();
  if (scope === 'week') query.set('scope', 'week');
  if (week) query.set('week', week);
  const suffix = query.size ? `?${query}` : '';
  return {
    page: `/${locale}/xp/share/${address}${suffix}`,
    image: `/${locale}/xp/card/${address}${suffix}`,
  };
}

export function marketSharePaths(locale: Locale, market: string) {
  const page = `/${locale}/markets/${market}`;
  return { page, image: `${page}/card` };
}

export function maskWallet(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}
