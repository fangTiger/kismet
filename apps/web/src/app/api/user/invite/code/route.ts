import { arcUserWriteHandlers } from '../../../../../server/users/runtime';

export const runtime = 'nodejs';

export function POST(request: Request): Promise<Response> {
  return arcUserWriteHandlers().generateInviteCode(request);
}
