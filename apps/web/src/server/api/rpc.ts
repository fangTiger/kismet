import {
  hexData,
  RPC_CALL_GAS_LIMIT,
  RPC_MAX_BLOCK_AGE,
  RPC_MAX_BLOCK_LEAD,
  rpcEndpoint,
  rpcErrorSchema,
  rpcResultSchemas,
} from 'kismet-api';
import { logServerError } from 'kismet-sdk/server';
import { BaseError, RpcRequestError, type EIP1193RequestFn } from 'viem';
import type { z } from 'zod';
import { createArcServerClient } from '../arc-rpc';
import { contractJson } from './http';
import { MemoryTokenBucket, requestIp } from './memory';

const MAX_BODY_BYTES = 24_576;
const CACHE_MS = 2_000;
const MAX_CACHE_ENTRIES = 512;
const defaultCallGas = `0x${RPC_CALL_GAS_LIMIT.toString(16)}`;
const revertDataSchema = hexData.max(16_386);

type RpcInput = z.output<typeof rpcEndpoint.body>;
type Upstream = (
  request: Pick<RpcInput, 'method' | 'params'>,
) => Promise<unknown>;

function sendToArc(input: Pick<RpcInput, 'method' | 'params'>) {
  const client = createArcServerClient({ budgetMs: 8_000, timeoutMs: 2_500 });
  return (client.request as EIP1193RequestFn)(input);
}

function rpcError(
  id: RpcInput['id'],
  status: number,
  code: number,
  message: string,
  data?: string,
) {
  return contractJson(
    rpcErrorSchema,
    {
      jsonrpc: '2.0',
      id,
      error: { code, message, data },
    },
    status,
    status === 429 ? { 'Retry-After': '1' } : undefined,
  );
}

export function createRpcHandler({
  send = sendToArc,
  now = Date.now,
  rateLimit,
}: {
  send?: Upstream;
  now?: () => number;
  rateLimit?: (request: Request) => boolean;
} = {}) {
  const bucket = new MemoryTokenBucket({
    capacity: 80,
    refillPerSecond: 8,
    now,
  });
  const take =
    rateLimit ?? ((request: Request) => bucket.take(requestIp(request)));
  const cache = new Map<string, { result: unknown; expiresAt: number }>();

  let headRequest: Promise<bigint> | undefined;
  function currentHead() {
    // 同一批区块快照查询共享正在进行的链头校验。
    headRequest ??= send({ method: 'eth_blockNumber', params: [] })
      .then((value) => BigInt(rpcResultSchemas.eth_blockNumber.parse(value)))
      .finally(() => { headRequest = undefined; });
    return headRequest;
  }

  return async (request: Request) => {
    if (!take(request)) return rpcError(null, 429, -32005, '请求过于频繁');
    let payload: unknown;
    try {
      if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES)
        return rpcError(null, 400, -32600, 'RPC 请求过大');
      const raw = await request.text();
      if (Buffer.byteLength(raw) > MAX_BODY_BYTES)
        return rpcError(null, 400, -32600, 'RPC 请求过大');
      payload = JSON.parse(raw);
    } catch {
      return rpcError(null, 400, -32700, 'RPC 请求不是有效的 JSON');
    }
    const parsed = rpcEndpoint.body.safeParse(payload);
    if (!parsed.success) {
      const envelope = rpcErrorSchema.pick({ id: true }).safeParse(payload);
      return rpcError(
        envelope.data?.id ?? null,
        400,
        -32600,
        'RPC 方法或参数无效',
      );
    }

    const { id, method } = parsed.data;
    let params = parsed.data.params;
    if (parsed.data.method === 'eth_call') {
      const [call, block = 'latest'] = parsed.data.params;
      params = [{ ...call, gas: call.gas ?? defaultCallGas }, block];
    }
    const block = params[1];
    if (typeof block === 'string' && block.startsWith('0x')) {
      let head: bigint;
      try {
        head = await currentHead();
      } catch (error) {
        logServerError('rpc-api', 'eth_blockNumber', error, {
          responseStatus: 503,
        });
        return rpcError(id, 503, -32000, '链头查询暂时不可用');
      }
      const requested = BigInt(block);
      if (
        requested > head + RPC_MAX_BLOCK_LEAD ||
        head - requested > RPC_MAX_BLOCK_AGE
      ) {
        return rpcError(
          id,
          400,
          -32602,
          `区块必须位于链头之前 ${RPC_MAX_BLOCK_AGE} 块至之后 ${RPC_MAX_BLOCK_LEAD} 块范围内`,
        );
      }
    }

    try {
      // 钱包的下一笔交易和广播重试必须使用最新的待处理 nonce。
      const key = method === 'eth_getTransactionCount' && block === 'pending'
        ? undefined : JSON.stringify([method, params]);
      const entry = key === undefined ? undefined : cache.get(key);
      if (entry && entry.expiresAt > now()) {
        return contractJson(rpcEndpoint.response, {
          jsonrpc: '2.0',
          id,
          result: entry.result,
        });
      }

      const result = rpcResultSchemas[method].parse(
        await send({ method, params }),
      );
      if (key !== undefined) {
        if (cache.size >= MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        cache.set(key, { result, expiresAt: now() + CACHE_MS });
      }
      return contractJson(rpcEndpoint.response, { jsonrpc: '2.0', id, result });
    } catch (error) {
      if (method === 'eth_call' && error instanceof BaseError) {
        const cause = error.walk((value) => value instanceof RpcRequestError);
        if (
          cause instanceof RpcRequestError &&
          (cause.code === 3 || /^execution reverted\b/i.test(cause.details))
        ) {
          const data = revertDataSchema.safeParse(cause.data).data;
          return rpcError(id, 200, 3, 'execution reverted', data);
        }
      }
      logServerError('rpc-api', method, error, { responseStatus: 503 });
      return rpcError(id, 503, -32000, '链上查询暂时不可用');
    }
  };
}
