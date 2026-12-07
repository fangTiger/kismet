import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { getTerms } from '../../../../../server/read/users';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userTerms,
  ({ db, chainId, params, query }) =>
    getTerms(db, chainId, params.address, query),
  { cacheSeconds: 0 },
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
