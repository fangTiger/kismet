import { runCircleRoute } from '../../../../../server/circle/runtime';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return runCircleRoute('signMessage', request);
}
