import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../../../server/api/read';
import { getHoldings } from '../../../../../server/read/users';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.userHoldings,
  ({ db, params }) => getHoldings(db, getDeploymentFromEnv(), params.address),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
