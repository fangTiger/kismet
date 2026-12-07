import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { listTrades } from '../../../../../server/read/markets';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userTrades,
  ({ db, chainId, params, query }) =>
    listTrades(db, chainId, { address: params.address }, query),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
