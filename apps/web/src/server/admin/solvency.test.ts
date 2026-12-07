import { adminEndpoints } from 'kismet-api';
import { expect, it, vi } from 'vitest';
import { createAdminSolvencyHandler } from './solvency';

const market = '0x0000000000000000000000000000000000000001';
const request = new Request('https://kismet.test/api/admin/solvency');

it('未授权时不读取链上状态', async () => {
  const load = vi.fn();
  const protect = vi.fn(async () => new Response(null, { status: 403 }));
  expect(
    (await createAdminSolvencyHandler(protect, load)(request)).status,
  ).toBe(403);
  expect(load).not.toHaveBeenCalled();
  expect(protect.mock.calls[0]).toHaveLength(3);
});

it('按共享契约返回同一区块的有符号差额与未知状态', async () => {
  const load = vi.fn(async () => ({
    blockNumber: '10',
    items: [
      { market, balance: '9', totalMarketCap: '10', difference: '-1' },
      {
        market: market.replace(/1$/, '2'),
        balance: null,
        totalMarketCap: null,
        difference: null,
      },
    ],
  }));
  const handler = createAdminSolvencyHandler(
    (_, work) => work({ db: {} as never, actor: market, chainId: 5042002 }),
    load,
  );
  const response = await handler(request);
  expect(response.status).toBe(200);
  expect(adminEndpoints.solvency.response.parse(await response.json())).toEqual(
    await load(),
  );
  expect(
    adminEndpoints.solvency.response.safeParse({
      blockNumber: '10',
      items: [{ market, balance: '9', totalMarketCap: '10', difference: '1' }],
    }).success,
  ).toBe(false);
});
