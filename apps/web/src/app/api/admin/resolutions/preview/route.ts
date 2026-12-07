import { adminOperationHandlers } from '../../../../../server/admin/operations';

export const runtime = 'nodejs';

export function POST(request: Request) {
  return adminOperationHandlers.previewResolution(request);
}
