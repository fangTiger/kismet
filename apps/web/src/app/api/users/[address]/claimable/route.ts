import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { getClaimable } from '../../../../../server/read/users';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userClaimable,
  ({ db, chainId, params }) => getClaimable(db, chainId, params.address),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
