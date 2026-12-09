import { createBlitzHandlers } from '../../../../../server/blitz/routes';

export const runtime = 'nodejs';
export const maxDuration = 30;

const { snapshot } = createBlitzHandlers();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ t: string }> },
) {
  return snapshot(request, await params);
}
