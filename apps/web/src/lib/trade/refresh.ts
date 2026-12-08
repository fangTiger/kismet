import type { QueryClient } from '@tanstack/react-query';
import type { Address } from 'viem';
import { rememberMarketMinBlock } from '../read-api';

export async function refreshIndexedMarket(
  client: QueryClient,
  market: Address,
  block: bigint,
) {
  rememberMarketMinBlock(market, block);
  await Promise.all([
    client.invalidateQueries({ queryKey: ['market-trades', market] }),
    client.invalidateQueries({ queryKey: ['market-history', market] }),
    client.invalidateQueries({ queryKey: ['market-detail', market] }),
    client.invalidateQueries({ queryKey: ['markets'] }),
    client.invalidateQueries({ queryKey: ['market-outcomes'] }),
    client.invalidateQueries({ queryKey: ['market-holders', market] }),
    client.invalidateQueries({ queryKey: ['market-pool-total'] }),
  ]);
}

export function refreshUserQueries(client: QueryClient, account: Address) {
  return client.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey.some(
        (key) =>
          typeof key === 'string' &&
          key.toLowerCase() === account.toLowerCase(),
      ),
  });
}
