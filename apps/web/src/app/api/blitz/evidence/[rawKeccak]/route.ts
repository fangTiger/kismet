import { createBlitzHandlers } from '../../../../../server/blitz/routes';

export const runtime = 'nodejs';

const { evidence } = createBlitzHandlers();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ rawKeccak: string }> },
) {
  return evidence(request, await params);
}
