import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../../../server/api/read';
import { getUserXp } from '../../../../../server/read/rewards';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userXp,
  ({ db, params, query }) =>
    getUserXp(db, getDeploymentFromEnv(), params.address, query),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
