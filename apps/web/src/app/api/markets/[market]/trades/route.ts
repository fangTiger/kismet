import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { listTrades } from '../../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.marketTrades,
  ({ db, chainId, params, query }) =>
    listTrades(db, chainId, { market: params.market }, query),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ market: string }> },
) {
  return handler(request, await params);
}
