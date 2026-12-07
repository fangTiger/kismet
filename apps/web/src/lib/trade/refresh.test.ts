import { QueryClient } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { readApi } from '../read-api';
import { refreshIndexedMarket } from './refresh';

it('成交入库后令同市场的各结果曲线与成交一同过期', async () => {
  const client = new QueryClient();
  const market = '0x0000000000000000000000000000000000000001';
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  await refreshIndexedMarket(client, market, 42n);
  for (const name of ['market-trades', 'market-history']) {
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: [name, market],
    });
  }
  const requests = vi.fn(async (_url: string) =>
    Response.json({}, { status: 409 }),
  );
  vi.stubGlobal('fetch', requests);
  try {
    await Promise.allSettled([
      readApi('marketTrades', { params: { market } }),
      readApi('priceHistory', { params: { market }, query: { tokenId: '1' } }),
    ]);
    expect(
      requests.mock.calls.map(([url]) =>
        new URL(url, 'https://test.local').searchParams.get('minBlock'),
      ),
    ).toEqual(['42', '42']);
  } finally {
    vi.unstubAllGlobals();
  }
});
