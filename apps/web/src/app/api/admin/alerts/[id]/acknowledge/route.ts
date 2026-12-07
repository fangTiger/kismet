import { adminAlertHandlers } from '../../../../../../server/admin/alerts';

export const runtime = 'nodejs';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return adminAlertHandlers.acknowledge(request, (await context.params).id);
}
