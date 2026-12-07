import { createPublicClient, defineChain, fallback, http } from 'viem';
import type { Chain, FallbackTransport, PublicClient } from 'viem';

export const ARC_TESTNET_CHAIN_ID = 5042002;
export const ARC_TESTNET_RPC_URL = 'https://rpc.testnet.arc.io';
export type ArcTestnet = Chain & { id: typeof ARC_TESTNET_CHAIN_ID };

export interface ArcTestnetOptions {
  rpcUrl?: string;
  fallbackRpcUrl?: string;
  env?: Readonly<Record<string, string | undefined>>;
}

export function createArcTestnet({
  rpcUrl,
  fallbackRpcUrl,
  env = typeof process === 'undefined' ? {} : process.env,
}: ArcTestnetOptions = {}): ArcTestnet {
  const primary =
    rpcUrl ??
    (env.ARC_RPC_URL || env.ARC_TESTNET_RPC_URL || ARC_TESTNET_RPC_URL);
  const backup =
    fallbackRpcUrl ??
    (env.ARC_RPC_FALLBACK_URL || env.ARC_TESTNET_FALLBACK_RPC_URL);
  return defineChain({
    id: ARC_TESTNET_CHAIN_ID,
    name: 'Arc Testnet',
    nativeCurrency: { name: 'USDC', symbol: 'USDC', decimals: 18 },
    rpcUrls: {
      default: {
        http: backup && backup !== primary ? [primary, backup] : [primary],
      },
    },
    blockExplorers: {
      default: { name: 'Arc Explorer', url: 'https://explorer.testnet.arc.io' },
    },
    testnet: true,
  });
}

export function createArcPublicClient(
  options?: ArcTestnetOptions,
): PublicClient<FallbackTransport, ArcTestnet> {
  const chain = createArcTestnet(options);
  const transports = chain.rpcUrls.default.http.map((url) => http(url));
  return createPublicClient({ chain, transport: fallback(transports) });
}
