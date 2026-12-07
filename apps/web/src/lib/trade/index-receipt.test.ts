import { afterEach, expect, it, vi } from 'vitest';
import { indexTradeReceipt } from './index-receipt';
import { readApi } from '../read-api';

const hash = `0x${'a'.repeat(64)}` as const;
const address = `0x${'b'.repeat(40)}` as const;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('入队后只查询回执，确认入库后用返回区块刷新地址读 API', async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { status: 'queued', blockNumber: null, receiptBlockNumber: '42' },
        { status: 202 },
      ),
    )
    .mockResolvedValueOnce(
      Response.json({
        status: 'queued',
        blockNumber: '41',
        receiptBlockNumber: '42',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ status: 'indexed', blockNumber: '50' }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal('fetch', fetch);
  const result = indexTradeReceipt(hash, address);
  await vi.advanceTimersByTimeAsync(10_000);
  await expect(result).resolves.toBe(50n);
  await expect(
    readApi('userHoldings', { params: { address }, query: { minBlock: '42' } }),
  ).rejects.toThrow();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    '/api/index/receipt',
    `/api/index/receipt/${hash}`,
    `/api/index/receipt/${hash}`,
    `/api/users/${address}/holdings?minBlock=50`,
  ]);
});

it('提交回执遇到网络错误时先查状态，再幂等提交同一哈希', async () => {
  vi.useFakeTimers();
  const fetch = vi
    .fn()
    .mockRejectedValueOnce(new Error('fetch failed'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(
      Response.json({ status: 'indexed', blockNumber: '51' }),
    );
  vi.stubGlobal('fetch', fetch);
  const result = indexTradeReceipt(hash, address);
  const confirmation = expect(result).resolves.toBe(51n);
  await vi.advanceTimersByTimeAsync(10_000);
  await confirmation;
  expect(fetch.mock.calls[0]).toEqual(fetch.mock.calls[2]);
});
