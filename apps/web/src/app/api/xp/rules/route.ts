import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../../server/api/read';
import { getLeaderboardRules } from '../../../../server/read/rewards';

export const runtime = 'nodejs';

const handler = createReadHandler(readEndpoints.xpRules, ({ db, query }) =>
  getLeaderboardRules(db, getDeploymentFromEnv(), query),
);

export async function GET(request: Request) {
  return handler(request);
}
