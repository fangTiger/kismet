import { getDeploymentFromEnv } from 'kismet-sdk';
import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { listRelatedMarkets } from '../../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.relatedMarkets,
  ({ db, params }) =>
    listRelatedMarkets(db, getDeploymentFromEnv(), params.market),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ market: string }> },
) {
  return handler(request, await params);
}
