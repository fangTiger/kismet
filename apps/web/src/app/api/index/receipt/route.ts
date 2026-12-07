import { arcReceiptHandlers } from '../../../../server/indexer/receipt-handlers';

export const runtime = 'nodejs';
export const maxDuration = 30;

export function POST(request: Request): Promise<Response> {
  return arcReceiptHandlers.post(request);
}
