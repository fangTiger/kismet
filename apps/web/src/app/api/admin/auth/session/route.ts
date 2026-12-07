import { adminEndpoints } from 'kismet-api';
import { adminJson } from '../../../../../server/admin/auth';
import { withAdmin } from '../../../../../server/admin/runtime';

export const runtime = 'nodejs';

export function GET(request: Request) {
  return withAdmin(
    request,
    async ({ actor }) =>
      adminJson(adminEndpoints.session.response, { address: actor }),
    { readOnly: true },
  );
}
