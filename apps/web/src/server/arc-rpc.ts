import { createArcTestnet, type ArcTestnet } from 'kismet-sdk';
import {
  classifyRpcError,
  DEFAULT_RPC_RETRY_BUDGET_MS,
  retryRpcCall,
  rpcTimeoutMs,
} from 'kismet-sdk/server';
import {
  createPublicClient,
  createTransport,
  http,
  shouldThrow,
  type EIP1193RequestFn,
  type Transport,
} from 'viem';

interface RpcTransportOptions {
  deadline?: number;
  budgetMs?: number;
  timeoutMs?: number;
}

export function arcRpcTransport(
  chain: ArcTestnet,
  { deadline, budgetMs, timeoutMs = rpcTimeoutMs() }: RpcTransportOptions = {},
): Transport {
  const endpoints = chain.rpcUrls.default.http.map((url) =>
    http(url, { timeout: timeoutMs, retryCount: 0 }),
  );
  return (config) => {
    const transports = endpoints.map((endpoint) => endpoint(config));
    const request = async (...args: Parameters<EIP1193RequestFn>) => {
      const round = async () => {
        let lastError: unknown;
        let rateError: unknown;
        for (const transport of transports) {
          try {
            return await transport.request(...args);
          } catch (error) {
            const kind = classifyRpcError(error);
            if (
              kind === 'range' ||
              (error instanceof Error && shouldThrow(error))
            )
              throw error;
            if (kind === 'rate-limit') rateError = error;
            lastError = error;
          }
        }
        // 备用端点的普通瞬时错误不能掩盖主端点的限流。
        throw classifyRpcError(lastError) === 'transient' && rateError
          ? rateError
          : lastError;
      };
      // 索引器按阶段重试，其他调用在传输层重试以覆盖 multicall 的内部链读。
      return budgetMs === undefined
        ? round()
        : retryRpcCall(round, {
            deadline: Math.min(deadline ?? Infinity, Date.now() + budgetMs),
          });
    };
    return createTransport({
      key: 'arc-rpc',
      name: 'Arc RPC',
      type: 'arc-rpc',
      request: request as EIP1193RequestFn,
      retryCount: 0,
    });
  };
}

export function createArcServerClient({
  deadline,
  budgetMs = DEFAULT_RPC_RETRY_BUDGET_MS,
  timeoutMs,
}: RpcTransportOptions = {}) {
  const chain = createArcTestnet();
  return createPublicClient({
    chain,
    transport: arcRpcTransport(chain, { deadline, budgetMs, timeoutMs }),
  });
}
