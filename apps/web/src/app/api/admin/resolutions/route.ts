import { adminOperationHandlers } from '../../../../server/admin/operations';

export const runtime = 'nodejs';
export const maxDuration = 60;

export function POST(request: Request) {
  return adminOperationHandlers.submitResolution(request);
}

export const GET = adminOperationHandlers.listResolutions;
