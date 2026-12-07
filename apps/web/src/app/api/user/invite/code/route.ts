import { runArcUserWrite } from '../../../../../server/users/runtime';

export const runtime = 'nodejs';

export function POST(request: Request): Promise<Response> {
  return runArcUserWrite('generateInviteCode', request);
}
