import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import {
  Leaderboard,
  LeaderboardTable,
} from '../../../components/portfolio/leaderboard';
import { isRestrictedRegion } from '../../../server/users/region';

export async function generateMetadata() {
  const t = await getTranslations('Leaderboard');
  return { title: t('title') };
}

export default async function LeaderboardPage() {
  return isRestrictedRegion({ headers: await headers() }) ? (
    <LeaderboardTable />
  ) : (
    <Leaderboard />
  );
}
