import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../../../server/api/read';
import { getBadge } from '../../../../../server/read/users';

export const runtime = 'nodejs';

const handler = createReadHandler(readEndpoints.userBadge, ({ db, params }) =>
  getBadge(db, getDeploymentFromEnv(), params.address),
);

export async function GET(
  request: Request,
  { params }: { params: Promise<{ address: string }> },
) {
  return handler(request, await params);
}
