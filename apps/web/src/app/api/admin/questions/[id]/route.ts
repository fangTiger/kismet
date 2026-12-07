import { adminOperationHandlers } from '../../../../../server/admin/operations';

export const runtime = 'nodejs';
export const maxDuration = 60;

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, context: Context) {
  return adminOperationHandlers.getQuestion(request, (await context.params).id);
}

export async function PUT(request: Request, context: Context) {
  return adminOperationHandlers.saveQuestion(
    request,
    (await context.params).id,
  );
}

export async function DELETE(request: Request, context: Context) {
  return adminOperationHandlers.deleteQuestion(
    request,
    (await context.params).id,
  );
}
