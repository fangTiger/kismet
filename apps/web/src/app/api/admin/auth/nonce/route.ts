import { adminNonce } from '../../../../../server/admin/runtime';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return adminNonce(request);
}
