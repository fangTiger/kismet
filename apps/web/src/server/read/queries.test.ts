import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDeployment, calMarginalPrice, powerCurveParams } from 'kismet-sdk';
import { pad, toEventSelector, type Address, type Hash } from 'viem';
import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../api/read';
import type { Database } from '../db/client';
import {
  holdings,
  markets,
  outcomes,
  outcomeSupplies,
  pricePoints,
  questionBank,
  questions,
  rawEvents,
  resolutions,
  trades,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import { marketCreated } from '../indexer/events';
import { getMarket, getPriceHistory, listMarkets, listTrades } from './markets';
import { getClaimable } from './users';

const deployment = getDeployment('release');
const { chainId } = deployment;
const current = 1_800_000_000n;
const now = new Date(Number(current) * 1000);
const address = (index: number) =>
  `0x${index.toString(16).padStart(40, '0')}` as Address;
const hash = (index: number) =>
  `0x${index.toString(16).padStart(64, '0')}` as Hash;
const first = address(1);
const second = address(2);
const third = address(3);
const finalised = address(4);
const user = address(99);
const unit = 10n ** 18n;

const event = (id: number, blockTimestamp = current - 100n, logIndex = 0) => ({
  chainId,
  txHash: hash(id),
  logIndex,
  blockNumber: 8000n + BigInt(id),
  blockTimestamp,
  transactionIndex: 0,
});

describe('读 API 数据查询', () => {
  let db: Database;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    await db.insert(questions).values(
      [1, 2, 3, 4].map((index) => ({
        chainId,
        questionId: hash(index),
        oracle: address(11),
        creator: address(12),
        title: `题目 ${index}`,
        timestampEnd: index === 4 ? current - 200n : current + 400n,
        ancillaryData: '0x' as const,
        ...(index === 4
          ? {
              status: 'finalised' as const,
              answer: 3n,
              resolvedAt: current - 150n,
              finalisedAt: current - 100n,
            }
          : {}),
      })),
    );
    await db.insert(markets).values(
      [1, 2, 3, 4].map((index) => ({
        chainId,
        market: address(index),
        questionId: hash(index),
        collateral: deployment.config.collateral,
        curve: deployment.addresses.curve.toLowerCase() as Address,
        timestampStart: index === 3 ? current + 100n : current - 1000n,
        totalMarketCap: index === 4 ? 101n : 1_000_000n,
      })),
    );
    await db.insert(rawEvents).values(
      [2, 3, 1, 4].map((index, offset) => ({
        ...event(70 + offset),
        blockNumber: 8070n + BigInt(Math.min(offset, 2)),
        transactionIndex: offset,
        address: deployment.addresses.controller.toLowerCase() as Address,
        data: '0x' as const,
        topics: [toEventSelector(marketCreated), pad(address(index))],
      })),
    );
    await db.insert(questionBank).values(
      [1, 2, 3].map((index) => ({
        id: `q${index}`,
        chainTitle: `题目 ${index}`,
        title: { zh: '问题', en: 'Question' },
        outcomes: [
          { zh: '是', en: 'Yes' },
          { zh: '否', en: 'No' },
        ],
        category: index === 3 ? 'tech' : 'politics',
        opensAt: new Date(Number(current - 1000n) * 1000),
        closesAt: new Date(Number(current + 400n) * 1000),
        evidenceRequirements: '',
        otSeed: 1n,
        maxSeedSpend: 1n,
        status: 'opened' as const,
        questionId: hash(index),
        market: address(index),
      })),
    );
    await db.insert(outcomes).values(
      [1, 2, 4].flatMap((index) =>
        [1n, 2n, 4n].map((tokenId) => ({
          chainId,
          questionId: hash(index),
          tokenId,
          name: tokenId.toString(),
        })),
      ),
    );
    await db.insert(outcomeSupplies).values([
      ...[1n, 2n, 4n].map((tokenId) => ({
        chainId,
        market: first,
        tokenId,
        supply: tokenId * unit,
      })),
      ...[1n, 2n, 4n].map((tokenId) => ({
        chainId,
        market: finalised,
        tokenId,
        supply: 5n * unit,
      })),
    ]);
    await db.insert(trades).values([
      {
        ...event(40),
        market: first,
        tokenId: 1n,
        user,
        side: 'buy',
        collateralAmount: 50n,
        protocolFee: 2n,
        integratorFee: 3n,
        otAmount: unit,
      },
      {
        ...event(41),
        market: second,
        tokenId: 2n,
        user,
        side: 'buy',
        collateralAmount: 100n,
        protocolFee: 2n,
        integratorFee: 3n,
        otAmount: unit,
      },
      {
        ...event(42, current - 86_401n),
        market: first,
        tokenId: 2n,
        user,
        side: 'sell',
        collateralAmount: 999n,
        protocolFee: 0n,
        integratorFee: 0n,
        otAmount: unit,
      },
    ]);
    await db.insert(pricePoints).values([
      {
        ...event(51, current - 50n),
        market: first,
        tokenId: 1n,
        supply: unit,
        price: 100n,
      },
      {
        ...event(52, current - 45n),
        market: first,
        tokenId: 1n,
        supply: unit,
        price: 121n,
      },
      {
        ...event(53, current - 10n),
        market: first,
        tokenId: 1n,
        supply: unit,
        price: 105n,
      },
    ]);
    await db.insert(holdings).values(
      [1n, 2n, 4n].map((tokenId) => ({
        chainId,
        market: finalised,
        address: user,
        tokenId,
        amount: (tokenId + 1n) * unit,
      })),
    );
    await db.insert(resolutions).values([
      {
        ...event(60),
        questionId: hash(4),
        previousAnswer: 0n,
        answer: 3n,
        kind: 'resolve',
        evidenceUri: 'ipfs://decision',
      },
      {
        ...event(61),
        questionId: hash(4),
        previousAnswer: 3n,
        answer: 3n,
        kind: 'finalise',
      },
    ]);
  });

  afterAll(async () => {
    await close?.();
  });

  it('过滤分类和交易中状态，按近 24 小时热度分页', async () => {
    const query = {
      sort: 'hot',
      status: 'trading',
      category: 'politics',
      limit: '1',
    } as const;
    const page = await listMarkets(db, deployment, query, now);
    expect(page.items.map((item) => item.market)).toEqual([second]);
    expect(page.nextCursor).toBeTypeOf('string');
    const next = await listMarkets(
      db,
      deployment,
      { ...query, cursor: page.nextCursor! },
      now,
    );
    expect(next.items.map((item) => item.market)).toEqual([first]);
    expect(next.nextCursor).toBeNull();
    const upcoming = await listMarkets(
      db,
      deployment,
      { sort: 'closing', status: 'upcoming', limit: '25' },
      now,
    );
    expect(upcoming.items.map((item) => item.market)).toEqual([third]);
  });

  it('用供应量计算边际价格及归一化隐含概率', async () => {
    const result = await getMarket(db, deployment, first, now);
    expect(result.outcomes[0]?.price).toBe(
      calMarginalPrice(
        powerCurveParams(deployment.config.curveParams),
        unit,
      ).toString(),
    );
    const probabilities = result.outcomes.map((outcome) =>
      BigInt(outcome.impliedProbability),
    );
    expect(
      probabilities.reduce((total, probability) => total + probability, 0n),
    ).toBeGreaterThan(unit - 4n);
    const finished = await getMarket(db, deployment, finalised, now);
    expect(finished).toMatchObject({
      status: 'finalised',
      resolution: { answer: '3', evidenceUri: 'ipfs://decision' },
    });
  });

  it('最新排序按开市事件区块，与开始时间无关', async () => {
    const firstPage = await listMarkets(
      db,
      deployment,
      { sort: 'latest', limit: '2' },
      now,
    );
    expect(firstPage.items.map((item) => item.market)).toEqual([
      finalised,
      first,
    ]);
    const secondPage = await listMarkets(
      db,
      deployment,
      { sort: 'latest', limit: '2', cursor: firstPage.nextCursor! },
      now,
    );
    expect(secondPage.items.map((item) => item.market)).toEqual([
      third,
      second,
    ]);
  });

  it('按时间桶保留最后一个价格，并在过宽区间返回 400', async () => {
    const base = {
      tokenId: '1',
      granularity: '1m',
      to: current.toString(),
    } as const;
    const history = await getPriceHistory(
      db,
      chainId,
      first,
      { ...base, from: (current - 60n).toString() },
      now,
    );
    expect(history.points).toEqual([
      {
        bucketStart: (current - 60n).toString(),
        price: '105',
        supply: unit.toString(),
      },
    ]);
    await expect(
      getPriceHistory(
        db,
        chainId,
        first,
        { tokenId: '1', granularity: '1m' },
        new Date(Number(current + 15n) * 1000),
      ),
    ).resolves.toMatchObject({
      points: expect.arrayContaining([
        expect.objectContaining({ price: '105' }),
      ]),
    });
    await expect(
      getPriceHistory(
        db,
        chainId,
        first,
        { ...base, from: (current - 600_000n).toString() },
        now,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('通过稳定事件游标分组成交历史', async () => {
    const firstPage = await listTrades(
      db,
      chainId,
      { address: user },
      { limit: '1' },
    );
    const secondPage = await listTrades(
      db,
      chainId,
      { address: user },
      { limit: '1', cursor: firstPage.nextCursor! },
    );
    expect(firstPage.items[0]?.txHash).toBe(hash(42));
    expect(secondPage.items[0]?.txHash).toBe(hash(41));
  });

  it('滚动兑奖将多个获胜结果一起取整并排除失败结果', async () => {
    const items = await getClaimable(db, chainId, user);
    expect(items).toEqual([
      {
        market: finalised,
        title: '题目 4',
        status: 'finalised',
        winningOt: (5n * unit).toString(),
        remainingWinningSupply: (10n * unit).toString(),
        pool: '101',
        estimatedPayout: '50',
        outcomes: [
          { tokenId: '1', amount: (2n * unit).toString() },
          { tokenId: '2', amount: (3n * unit).toString() },
        ],
      },
    ]);
  });

  it('从真实查询校验市场响应，拒绝超过页长上限及未知市场', async () => {
    const options = {
      withDb: <T>(load: (db: Database) => Promise<T>) => load(db),
      rateLimit: () => true,
    };
    const list = createReadHandler(
      readEndpoints.marketList,
      ({ db, query }) => listMarkets(db, deployment, query, now),
      options,
    );
    const detail = createReadHandler(
      readEndpoints.marketDetails,
      ({ db, params }) => getMarket(db, deployment, params.market, now),
      options,
    );
    const res = await list(
      new Request('https://test.example/api/markets?limit=1&sort=latest'),
    );
    expect(res.headers.get('cache-control')).toBe(
      'public, s-maxage=30, stale-while-revalidate=60',
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ items: [{ market: finalised }] });
    expect(
      (await list(new Request('https://test.example/api/markets?limit=51')))
        .status,
    ).toBe(400);
    expect(
      (
        await detail(new Request('https://test.example/api/markets/fake'), {
          market: address(14),
        })
      ).status,
    ).toBe(404);
  });
});
