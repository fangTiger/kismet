import { headers } from 'next/headers';
import { getTranslations } from 'next-intl/server';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { logServerError } from 'kismet-sdk/server';
import {
  ConnectedXpLeaderboard,
  XpLeaderboard,
} from '../../../components/xp/xp-leaderboard';
import { withReadSnapshot } from '../../../server/db/client';
import { getLeaderboard } from '../../../server/read/rewards';
import { isRestrictedRegion } from '../../../server/users/region';

export async function generateMetadata() {
  const t = await getTranslations('Xp');
  return { title: t('title'), description: t('notice') };
}

async function loadInitial() {
  try {
    return await withReadSnapshot((db) =>
      getLeaderboard(db, getDeploymentFromEnv(), { scope: 'total' }),
    );
  } catch (error) {
    logServerError('xp-page', 'leaderboard', error, { database: true });
  }
}

export default async function XpPage({
  searchParams,
}: {
  searchParams: Promise<{ rules?: string }>;
}) {
  const [request, initial, search] = await Promise.all([
    headers(),
    loadInitial(),
    searchParams,
  ]);
  const openRules = search.rules === '1';
  return isRestrictedRegion({ headers: request }) ? (
    <XpLeaderboard initial={initial} openRules={openRules} />
  ) : (
    <ConnectedXpLeaderboard initial={initial} openRules={openRules} />
  );
}
