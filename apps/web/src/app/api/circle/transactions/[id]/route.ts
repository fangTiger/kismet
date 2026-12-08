import { runCircleRoute } from '../../../../../server/circle/runtime';

export const runtime = 'nodejs';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  return runCircleRoute('transaction', request, (await context.params).id);
}
