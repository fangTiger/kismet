import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../../server/api/read';
import { listMarketOutcomes } from '../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.marketOutcomes,
  ({ db, query }) => listMarketOutcomes(db, getDeploymentFromEnv(), query),
);

export async function GET(request: Request) {
  return handler(request);
}
