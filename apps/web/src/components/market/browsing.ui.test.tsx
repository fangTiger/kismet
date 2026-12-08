// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import type { ReadResponse } from 'kismet-api';
import { ftLensV2Abi, powerCurveAbi } from 'kismet-sdk';
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionResult,
  type Address,
  type Hex,
} from 'viem';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '../../../messages/en.json';
import { DataProvider } from '../data-provider';
import { Freshness } from '../freshness';
import { PriceChart } from './price-chart';
import { MarketDetail } from './market-detail';
import { MarketList } from './market-list';
import { TradePanel } from './trade-panel';

const market: ReadResponse<'marketList'>['items'][number] = {
  market: '0x0000000000000000000000000000000000000001',
  questionId: `0x${'0'.repeat(64)}`,
  title: '链上问题',
  titleTranslations: { zh: '实验室何时开放？', en: 'When will the lab open?' },
  status: 'trading',
  category: 'tech',
  timestampStart: '900',
  timestampEnd: '2000',
  volume24h: '123000000',
  volumeTotal: '400000000',
  totalMarketCap: '80000000',
  pool: '456000000',
  imageUri: '',
  outcomes: [
    {
      tokenId: '1',
      name: 'June',
      imageUri: '',
      supply: '1',
      price: '300000000000000000',
      marketCap: '30000000',
      potentialMultiple: 15.2,
      change24h: 4.5,
      impliedProbability: '375000000000000000',
    },
    {
      tokenId: '2',
      name: 'July',
      imageUri: '',
      supply: '1',
      price: '500000000000000000',
      marketCap: '50000000',
      potentialMultiple: 9.1,
      change24h: -1,
      impliedProbability: '625000000000000000',
    },
  ],
};

function wrapper({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <DataProvider>{children}</DataProvider>
    </NextIntlClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('未登录即可浏览、查看更多并按状态筛选', async () => {
  const next = {
    ...market,
    market: '0x0000000000000000000000000000000000000002',
    titleTranslations: { en: 'Another market', zh: '另一市场' },
  };
  const fetchMock = vi.fn().mockImplementation(async (url: string) =>
    Response.json({
      items: url.startsWith('/api/markets/outcomes')
        ? market.outcomes.map((outcome) => ({ market, outcome }))
        : url.includes('cursor=next')
          ? [next]
          : [],
      nextCursor: null,
    }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <MarketList
      initial={{ items: [market], nextCursor: 'next', categories: ['tech'] }}
      now={Math.floor(Date.now() / 1000)}
    />,
    { wrapper },
  );

  expect(
    screen.getByRole('link', { name: 'When will the lab open?' }),
  ).toHaveAttribute('href', `/en/markets/${market.market}`);
  expect(screen.getByText('$50.00')).toBeVisible();
  expect(screen.getByText(/9.1x/)).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Outcomes' }));
  expect(await screen.findAllByRole('link', { name: /^Buy / })).toHaveLength(2);
  await userEvent.click(screen.getByRole('button', { name: 'Markets' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect(
    await screen.findByRole('link', { name: 'Another market' }),
  ).toBeVisible();
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Status' }),
    'closed',
  );
  expect(
    await screen.findByText('No markets match these filters.'),
  ).toBeVisible();
  await userEvent.click(screen.getByRole('button', { name: 'Technology' }));
  await userEvent.selectOptions(
    screen.getByRole('combobox', { name: 'Sort by' }),
    'latest',
  );
  await screen.findByText('No markets match these filters.');
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    expect.stringContaining('/api/markets/outcomes'),
    expect.stringContaining('cursor=next'),
    expect.stringContaining('status=closed'),
    expect.stringContaining('category=tech'),
    expect.stringContaining('sort=latest'),
  ]);
});

it.each([
  ['upcoming', 'Trading opens at the scheduled start.'],
  ['closed', 'Trading has ended for this market.'],
  ['resolved', 'Trading has ended for this market.'],
] as const)('解释 %s 状态下禁用的交易入口', (status, reason) => {
  render(<TradePanel status={status} />, { wrapper });
  expect(screen.getByRole('button', { name: 'Trade' })).toBeDisabled();
  expect(screen.getByText(reason)).toBeVisible();
});

it.each([
  [true, 5],
  [false, 1900],
])(
  '状态接口标记滞后或超出正常调度区间时提醒',
  async (stale, indexLagSeconds) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          chainId: 5042002,
          deployment: 'drill',
          addresses: {},
          paused: null,
          ruleVersion: 'v1',
          lastSuccessfulScheduleAt: null,
          lastSuccessfulIndexAt: null,
          indexedBlock: '100',
          headBlock: '120',
          indexedBlockTimestamp: '100',
          indexLagSeconds,
          expectedMaxLagSeconds: 1860,
          staleAfterSeconds: 3600,
          stale,
        }),
      ),
    );
    render(<Freshness />, { wrapper });
    expect(await screen.findByText('Data is syncing')).toBeVisible();
  },
);

it('继续显示索引滞后，同时用链上供应与 18 位链上价格刷新详情', async () => {
  const now = Math.floor(Date.now() / 1000);
  const curve = '0x0000000000000000000000000000000000000002';
  const { body, addresses } = rpcFixture(market.market, curve);
  const detail: ReadResponse<'marketDetails'> = {
    ...market,
    curve,
    collateral: market.market,
    pool: '1234567',
    status: 'resolved',
    timestampStart: String(now - 4000),
    timestampEnd: String(now - 2000),
    resolution: {
      answer: '1',
      evidenceUri: 'https://example.org/evidence',
      resolvedAt: String(now - 1800),
      disputeWindowEndsAt: String(now + 3600),
      finalisedAt: null,
    },
  };
  const fetchMock = vi.fn(async (url: string | URL, options?: RequestInit) => {
    if (String(url) === '/api/rpc') {
      const call = JSON.parse(String(options?.body));
      return Response.json({
        jsonrpc: '2.0',
        id: call.id,
        result: body(call.params[0]),
      });
    }
    if (String(url) === '/api/status')
      return Response.json({
        chainId: 5042002,
        deployment: 'drill',
        addresses: {},
        paused: false,
        ruleVersion: 'v1',
        lastSuccessfulScheduleAt: null,
        lastSuccessfulIndexAt: null,
        indexedBlock: '100',
        headBlock: '120',
        indexedBlockTimestamp: '100',
        indexLagSeconds: 4000,
        expectedMaxLagSeconds: 1860,
        staleAfterSeconds: 3600,
        stale: true,
      });
    if (String(url).endsWith('/related')) return Response.json({ items: [] });
    if (String(url).includes('/prices'))
      return Response.json({
        market: market.market,
        tokenId: '1',
        granularity: '1h',
        from: '1',
        to: '2',
        points: [],
      });
    return Response.json(detail);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <>
      <Freshness />
      <MarketDetail
        initial={detail}
        lens={addresses.lens}
        trades={{ items: [], nextCursor: null }}
        now={now}
      />
    </>,
    { wrapper },
  );

  expect(screen.getByText('Indexed snapshot')).toBeVisible();
  expect(await screen.findByText('Data is syncing')).toBeVisible();
  expect(await screen.findByText('Live on-chain')).toBeVisible();
  expect(
    screen.getByTitle(/Supply 7 OT.*0.300000000000000001 USDC/),
  ).toBeVisible();
  const outcomeRow = screen.getByRole('row', { name: /June/ });
  expect(outcomeRow).toHaveTextContent('34.43%');
  expect(outcomeRow).not.toHaveTextContent('37.5%');
  expect(
    screen.getByText('34.43%', { selector: '.chart-legend strong' }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'June' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await userEvent.click(screen.getByRole('button', { name: 'July' }));
  expect(screen.getByRole('button', { name: 'July' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByRole('tab', { name: 'Holders' })).toBeVisible();
  expect(screen.getByRole('tab', { name: 'My positions' })).toBeVisible();
  await userEvent.click(screen.getByRole('tab', { name: 'Resolution' }));
  expect(screen.getByRole('link', { name: 'View evidence' })).toHaveAttribute(
    'href',
    'https://example.org/evidence',
  );
  expect(
    screen.getByText('Dispute window ends in', { exact: false }),
  ).toBeVisible();
  expect(screen.getByRole('button', { name: 'Trade' })).toBeDisabled();
});

function rpcFixture(marketAddress: Address, curve: Address) {
  const addresses = {
    lens: '0x0000000000000000000000000000000000000003',
  } as const;
  const snapshot = encodeFunctionResult({
    abi: ftLensV2Abi,
    functionName: 'snapshotMarket',
    result: {
      ots: [
        {
          tokenId: 1n,
          price: 300000n,
          supply: 7n * 10n ** 18n,
          totalMarketCap: 1234567n,
          payoutPerOt: 0n,
          marketCap: 0n,
        },
        {
          tokenId: 2n,
          price: 500000n,
          supply: 8n * 10n ** 18n,
          totalMarketCap: 1234567n,
          payoutPerOt: 0n,
          marketCap: 0n,
        },
      ],
      deploy: {
        collateral: marketAddress,
        parentTokenId: 0n,
        questionId: market.questionId,
        curve,
        timestampStart: 1n,
      },
      state: {
        market: marketAddress,
        curve,
        timestampStart: 1n,
        totalMarketCap: 1234567n,
        treasury: marketAddress,
        numOutcomes: 2n,
        timestampEnd: 2n,
        answer: 1n,
        isFinalised: false,
      },
    },
  });
  return {
    addresses,
    body(call: { to: Address; data: Hex }) {
      if (call.to === addresses.lens) return snapshot;
      expect(call.to).toBe(curve);
      const decoded = decodeFunctionData({
        abi: powerCurveAbi,
        data: call.data,
      });
      expect(decoded.functionName).toBe('simMarginalPrice');
      return encodeAbiParameters(
        [{ type: 'uint256' }],
        [
          decoded.args?.at(-1) === 7n * 10n ** 18n
            ? 300000000000000001n
            : 500000000000000000n,
        ],
      );
    },
  };
}

it.each([
  ['resolved', '1', 'Provisional', 1],
  ['finalised', '2', '✓ Winner', 1],
  ['timeout', '3', '✓ Winner', 2],
] as const)('在 %s 卡片标注暂定或获胜结果', (status, answer, label, count) => {
  render(
    <MarketList
      initial={{ items: [{ ...market, status, answer }], nextCursor: null }}
      now={Math.floor(Date.now() / 1000)}
    />,
    { wrapper },
  );
  expect(screen.getAllByText(label)).toHaveLength(count);
  if (status !== 'resolved') expect(screen.queryByText('37.5%')).toBeNull();
  if (status === 'timeout')
    expect(
      screen.getByText('All outcomes win in timeout settlement.'),
    ).toBeVisible();
});

it('从市场截止时间计算七天后的超时结算时间', () => {
  const now = Math.floor(Date.now() / 1000);
  render(
    <MarketList
      initial={{
        items: [
          { ...market, status: 'closed', timestampEnd: String(now - 60) },
        ],
        nextCursor: null,
      }}
      now={now}
    />,
    { wrapper },
  );
  expect(
    screen.getByText(/the market becomes eligible for timeout settlement/),
  ).toBeVisible();
  expect(screen.getByText(/6 days 23 hrs/)).toBeVisible();
});

it('多结果历史请求失败时退出加载态，并可手动重试', async () => {
  const now = 1500;
  let failed = true;
  const read = vi.fn(async (url: string) => {
    if (failed) return new Response(null, { status: 503 });
    const tokenId = new URL(url, 'http://localhost').searchParams.get(
      'tokenId',
    );
    return Response.json({
      market: market.market,
      tokenId,
      granularity: '1d',
      from: '900',
      to: '1501',
      points: [],
    });
  });
  vi.stubGlobal('fetch', read);
  const detail = {
    ...market,
    curve: market.market,
    collateral: market.market,
    pool: '1',
    resolution: {
      answer: '0',
      evidenceUri: null,
      resolvedAt: null,
      disputeWindowEndsAt: null,
      finalisedAt: null,
    },
  };
  render(<PriceChart market={detail} now={now} />, { wrapper });
  const retry = await screen.findByRole('button', { name: 'Retry' });
  expect(screen.getByText('Price history is unavailable.')).toBeVisible();
  failed = false;
  await userEvent.click(retry);
  expect(
    await screen.findByText('No market cap history in this range.'),
  ).toBeVisible();
  expect(read).toHaveBeenCalledTimes(4);
});
