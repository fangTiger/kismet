import { adminLogout } from '../../../../../server/admin/runtime';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return adminLogout(request);
}
