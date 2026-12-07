import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../../../../../server/api/read';
import { getInvites } from '../../../../../server/read/users';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userInvites,
  ({ db, chainId, params }) => getInvites(db, chainId, params.address),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
