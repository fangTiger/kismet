import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../server/api/read';
import { listMarkets } from '../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(readEndpoints.marketList, ({ db, query }) =>
  listMarkets(db, getDeploymentFromEnv(), query),
);

export async function GET(request: Request) {
  return handler(request);
}
