import { redirect } from 'next/navigation';
import { shareLocale } from '../../../server/social/data';

export default async function LeaderboardPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return redirect(`/${shareLocale(locale)}/xp#rankings`);
}
