import { readEndpoints } from 'kismet-api';
import { getDeploymentFromEnv } from 'kismet-sdk';
import { createReadHandler } from '../../../server/api/read';
import { withDb } from '../../../server/db/client';
import { getStatus } from '../../../server/read/status';

export const runtime = 'nodejs';

const handler = createReadHandler(
  readEndpoints.status,
  ({ db }) => getStatus(db, getDeploymentFromEnv()),
  { withDb: (load) => withDb(load), cacheSeconds: 30, staleSeconds: 30 },
);

export async function GET(request: Request) {
  return handler(request);
}
