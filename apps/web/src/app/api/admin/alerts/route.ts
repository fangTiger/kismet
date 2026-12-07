import { adminAlertHandlers } from '../../../../server/admin/alerts';

export const runtime = 'nodejs';

export function GET(request: Request) {
  return adminAlertHandlers.list(request);
}
