import { adminEndpoints, type ResponseBody } from 'kismet-api';
import { logServerError } from 'kismet-sdk/server';
import { createArcServerClient } from '../arc-rpc';
import { readSolvency } from '../monitoring/solvency';
import { adminJson, type AdminContext, type createAdminAuth } from './auth';
import { withAdmin } from './runtime';

export function createAdminSolvencyHandler(
  protect: ReturnType<typeof createAdminAuth>['protect'],
  load: (
    context: AdminContext,
  ) => Promise<ResponseBody<typeof adminEndpoints.solvency>>,
) {
  return (request: Request) =>
    protect(
      request,
      async (context) =>
        adminJson(adminEndpoints.solvency.response, await load(context)),
      { readOnly: true },
    );
}

export const adminSolvency = createAdminSolvencyHandler(
  withAdmin,
  async ({ db, chainId }) => {
    const rpc = createArcServerClient();
    const blockNumber = await rpc
      .getBlockNumber({ cacheTime: 0 })
      .catch((error: unknown) => {
        logServerError('admin-api', 'solvency-head', error, { level: 'warn' });
        return undefined;
      });
    return readSolvency({ db, chainId, blockNumber, rpc });
  },
);
