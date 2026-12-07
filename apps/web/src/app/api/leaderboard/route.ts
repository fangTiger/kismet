import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../server/api/read';
import { getLeaderboard } from '../../../server/read/rewards';

export const runtime = 'nodejs';

const handler = createReadHandler(readEndpoints.leaderboard, ({ db, query }) =>
  getLeaderboard(db, getDeploymentFromEnv(), query),
);

export async function GET(request: Request) {
  return handler(request);
}
