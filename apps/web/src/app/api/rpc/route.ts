import { createRpcHandler } from '../../../server/api/rpc';

export const runtime = 'nodejs';
// 数字区块请求先查链头，两次查询各自支持主备 RPC。
export const maxDuration = 15;

const handle = createRpcHandler();

export function POST(request: Request) {
  return handle(request);
}
