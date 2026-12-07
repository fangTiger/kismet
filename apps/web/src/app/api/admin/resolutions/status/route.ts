import { adminOperationHandlers } from '../../../../../server/admin/operations';

export const runtime = 'nodejs';
export const maxDuration = 60;

export const GET = adminOperationHandlers.resolutionStatus;
