import { createRpcHandler } from '../../../server/api/rpc';

export const runtime = 'nodejs';
export const maxDuration = 10;

const handle = createRpcHandler();

export function POST(request: Request) {
  return handle(request);
}
