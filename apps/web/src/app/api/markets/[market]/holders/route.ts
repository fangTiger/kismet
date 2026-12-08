import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { listMarketHolders } from '../../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.marketHolders,
  ({ db, chainId, params, query }) =>
    listMarketHolders(db, chainId, params.market, query),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ market: string }> },
) {
  return handler(request, await params);
}
