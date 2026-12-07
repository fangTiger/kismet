import { getTranslations } from 'next-intl/server';
import { Leaderboard } from '../../../components/portfolio/leaderboard';

export async function generateMetadata() {
  const t = await getTranslations('Leaderboard');
  return { title: t('title') };
}

export default function LeaderboardPage() {
  return <Leaderboard />;
}
