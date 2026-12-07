import { adminOperationHandlers } from '../../../../server/admin/operations';

export const runtime = 'nodejs';
export const maxDuration = 60;

export function GET(request: Request) {
  return adminOperationHandlers.listQuestions(request);
}

export function POST(request: Request) {
  return adminOperationHandlers.saveQuestion(request);
}
