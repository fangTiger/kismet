import { arcReceiptHandlers } from '../../../../../server/indexer/receipt-handlers';

export const runtime = 'nodejs';
export const maxDuration = 30;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ hash: string }> },
): Promise<Response> {
  const { hash } = await params;
  return arcReceiptHandlers.get(request, hash);
}
