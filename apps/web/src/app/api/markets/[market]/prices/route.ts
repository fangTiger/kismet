import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { getPriceHistory } from '../../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.priceHistory,
  ({ db, chainId, params, query }) =>
    getPriceHistory(db, chainId, params.market, query),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ market: string }> },
) {
  return handler(request, await params);
}
