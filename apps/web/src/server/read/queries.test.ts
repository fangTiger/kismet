import { readPublishedTerms } from '../users/terms';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  getDeployment,
  calMarginalPrice,
  ftMarketV2Abi,
  powerCurveParams,
} from 'kismet-sdk';
import {
  encodeAbiParameters,
  encodeEventTopics,
  pad,
  toEventSelector,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { readEndpoints } from 'kismet-api';
import { createReadHandler } from '../api/read';
import type { Database } from '../db/client';
import {
  badges,
  holdings,
  invitations,
  inviteCodes,
  markets,
  outcomes,
  outcomeSupplies,
  pricePoints,
  questionBank,
  questions,
  rawEvents,
  resolutions,
  termsConsents,
  trades,
} from '../db/schema';
import { createTestDb } from '../db/testing';
import { marketCreated } from '../indexer/events';
import { getMarket, getPriceHistory, listMarkets, listTrades } from './markets';
import {
  getBadge,
  getClaimable,
  getHoldings,
  getInvites,
  getTerms,
} from './users';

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

  it('公开市场指标和双语标题搜索', async () => {
    const query = readEndpoints.marketList.query.parse({ q: '  QUESTION ' });
    const page = await listMarkets(db, deployment, query, now);
    expect(page.items.map((item) => item.market)).toEqual([
      second,
      first,
      third,
    ]);
    expect(page.totalPool).toBe('3000101');
    const item = page.items.find((item) => item.market === first)!;
    expect(item.volumeTotal).toBe('1049');
    expect(item.totalMarketCap).toBe(
      String(
        item.outcomes.reduce((sum, row) => sum + BigInt(row.marketCap), 0n),
      ),
    );
    const firstOutcome = item.outcomes[0]!;
    expect(firstOutcome.potentialMultiple).toBeGreaterThan(0);
    expect(firstOutcome.change24h).toBeCloseTo(
      Number(BigInt(firstOutcome.price) - 100_000_000_000_000n) / 1e12,
    );
    expect(readEndpoints.marketList.response.parse(page)).toEqual(page);
    expect((await getMarket(db, deployment, first, now)).totalMarketCap).toBe(
      item.totalMarketCap,
    );
  });

  it('优先返回允许的链上图片，其次返回题库图片', async () => {
    expect((await getMarket(db, deployment, first, now)).imageUri).toBe(
      'https://ipfs.io/ipfs/QmExample/cover.png',
    );
    expect((await getMarket(db, deployment, second, now)).imageUri).toBe(
      'https://i.imgur.com/cover.png',
    );
    expect((await getMarket(db, deployment, finalised, now)).imageUri).toBe('');
  });

  it('查询各结果持有人及同分类关联市场', async () => {
    const marketQueries = await import('./markets');
    const holderData = await marketQueries.listMarketHolders(
      db,
      chainId,
      first,
      { limit: '1' },
    );
    expect(readEndpoints.marketHolders.response.parse(holderData)).toEqual({
      outcomes: [
        {
          tokenId: '1',
          holders: [
            { address: user, amount: unit.toString(), share: unit.toString() },
          ],
        },
        { tokenId: '2', holders: [] },
        { tokenId: '4', holders: [] },
      ],
    });
    const related = await marketQueries.listRelatedMarkets(
      db,
      deployment,
      first,
      now,
    );
    expect(
      readEndpoints.relatedMarkets.response
        .parse(related)
        .items.map((item) => item.market),
    ).toEqual([second]);
    await expect(
      marketQueries.listRelatedMarkets(db, deployment, address(500), now),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('结果榜跨市场按市值降序且支持游标与筛选', async () => {
    const marketQueries = await import('./markets');
    const params = readEndpoints.marketOutcomes.query.parse({ limit: '2' });
    const page = await marketQueries.listMarketOutcomes(
      db,
      deployment,
      params,
      now,
    );
    const next = await marketQueries.listMarketOutcomes(
      db,
      deployment,
      { ...params, cursor: page.nextCursor! },
      now,
    );
    const entries = [...page.items, ...next.items];
    expect(readEndpoints.marketOutcomes.response.parse(page)).toEqual(page);
    expect(
      new Set(
        entries.map(
          ({ market, outcome }) => `${market.market}/${outcome.tokenId}`,
        ),
      ).size,
    ).toBe(4);
    expect(
      entries.every(
        ({ outcome }, i) =>
          i === 0 ||
          BigInt(entries[i - 1]!.outcome.marketCap) >=
            BigInt(outcome.marketCap),
      ),
    ).toBe(true);
    expect(
      (
        await marketQueries.listMarketOutcomes(
          db,
          deployment,
          { ...params, q: 'Question' },
          now,
        )
      ).items.every(({ market }) => market.market !== finalised),
    ).toBe(true);
  });

  beforeAll(async () => {
    ({ db, close } = await createTestDb());
    await db.insert(questions).values(
      [1, 2, 3, 4].map((index) => ({
        chainId,
        questionId: hash(index),
        oracle: address(11),
        creator: address(12),
        title: `题目 ${index}`,
        imageUri: index === 1 ? 'ipfs://QmExample/cover.png' : '',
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
        imageUri: 'https://i.imgur.com/cover.png',
        opensAt: new Date(Number(current - 1000n) * 1000),
        closesAt: new Date(Number(current + 400n) * 1000),
        evidenceRequirements: index === 1 ? '公开数据来源' : '',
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
        ...event(40, current - 100n, 1),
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
        ...event(54, current - 1_001n),
        market: first,
        tokenId: 1n,
        supply: unit,
        price: 100_000_000_000_000n,
      },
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
    await db.insert(rawEvents).values({
      ...event(40),
      address: first,
      topics: encodeEventTopics({
        abi: ftMarketV2Abi,
        eventName: 'Transfer',
        args: { sender: zeroAddress, receiver: user, id: 1n },
      }) as readonly Hex[],
      data: encodeAbiParameters(
        [{ type: 'address' }, { type: 'uint256' }],
        [deployment.addresses.router, unit],
      ),
    });
    await db.insert(holdings).values([
      { chainId, market: first, address: user, tokenId: 1n, amount: unit },
      { chainId, market: first, address: user, tokenId: 2n, amount: 0n },
    ]);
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

  it('为浏览页返回题库文案、全部分类与索引奖池，并兼容链上旧题', async () => {
    const page = await listMarkets(
      db,
      deployment,
      {
        sort: 'hot',
        category: 'politics',
        limit: '1',
      },
      now,
    );
    expect(readEndpoints.marketList.response.parse(page)).toMatchObject({
      categories: ['politics', 'tech'],
      items: [
        { titleTranslations: { zh: '问题', en: 'Question' }, pool: '1000000' },
      ],
    });
    expect(await getMarket(db, deployment, first, now)).toMatchObject({
      evidenceRequirements: '公开数据来源',
      outcomes: [
        { nameTranslations: { zh: '是', en: 'Yes' } },
        { nameTranslations: { zh: '否', en: 'No' } },
        { name: '4' },
      ],
    });
    const legacy = await getMarket(db, deployment, finalised, now);
    expect(legacy.title).toBe('题目 4');
    expect(legacy.titleTranslations).toBeUndefined();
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

  it('读 API 用每笔成交后对应的供应与边际价格计算历史市值', async () => {
    const buy = event(80, current - 200n, 5);
    const sell = event(80, current - 200n, 10);
    const row = {
      market: finalised,
      tokenId: 1n,
      user,
      collateralAmount: 1_000_000n,
      protocolFee: 0n,
      integratorFee: 0n,
      otAmount: unit,
    };
    await db.insert(trades).values([
      { ...buy, ...row, side: 'buy' },
      { ...sell, ...row, side: 'sell' },
      { ...event(81, current - 100n), ...row, side: 'sell' },
    ]);
    const point = (
      logIndex: number,
      tokenId: bigint,
      supply: bigint,
      price: bigint,
    ) => ({
      ...buy,
      logIndex,
      market: finalised,
      tokenId,
      supply,
      price,
    });
    await db
      .insert(pricePoints)
      .values([
        point(4, 1n, 3n * unit, unit / 2n),
        point(8, 1n, 2n * unit, unit / 4n),
        point(9, 2n, 4n * unit, unit),
        point(11, 1n, 9n * unit, unit),
      ]);
    const result = await listTrades(
      db,
      chainId,
      { market: finalised },
      {
        limit: '10',
      },
    );
    const payload = readEndpoints.marketTrades.response.parse(result);
    expect(payload.items.map(({ marketCap }) => marketCap)).toEqual([
      undefined,
      '500000',
      '1500000',
    ]);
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

  it('getHoldings 按市场和结果返回正余额、净成本与边际价格估值', async () => {
    const positions = await getHoldings(db, deployment, user, now);
    const marginalPrice = calMarginalPrice(
      powerCurveParams(deployment.config.curveParams),
      unit,
    );
    expect(readEndpoints.userHoldings.response.parse(positions)).toHaveLength(
      4,
    );
    expect(positions[0]).toEqual({
      market: first,
      title: '题目 1',
      status: 'trading',
      tokenId: '1',
      name: '1',
      amount: unit.toString(),
      cost: '50',
      averageCost: '50',
      unrealizedPnl: ((marginalPrice * unit) / 10n ** 30n - 50n).toString(),
      unrealizedReturn: Number((marginalPrice * unit) / 10n ** 30n - 50n) * 2,
      marginalPrice: marginalPrice.toString(),
      estimatedValue: ((marginalPrice * unit) / 10n ** 30n).toString(),
    });
    expect(positions.slice(1).every(({ market }) => market === finalised)).toBe(
      true,
    );
  });

  it('getInvites 区分邀请总数、有效邀请数与本人绑定状态', async () => {
    const valid = address(20);
    const invalid = address(21);
    const code = 'invite-test';
    await db.insert(inviteCodes).values({ chainId, code, owner: user });
    await db.insert(invitations).values([
      {
        chainId,
        invitee: valid,
        inviter: user,
        code,
        bindingBlock: 8000n,
        signature: '0x01',
      },
      {
        chainId,
        invitee: invalid,
        inviter: user,
        code,
        bindingBlock: 8000n,
        signature: '0x02',
        invalidatedAt: now,
      },
    ]);
    expect(await getInvites(db, chainId, user)).toEqual({
      code,
      bound: false,
      bindingValid: false,
      invited: 2,
      validInvitees: 1,
      referralXp: '0',
    });
    expect(await getInvites(db, chainId, valid)).toMatchObject({
      code: null,
      bound: true,
      bindingValid: true,
    });
    expect(await getInvites(db, chainId, invalid)).toMatchObject({
      bound: true,
      bindingValid: false,
    });
  });

  it('getBadge 按成交判定资格，并区分可领取和已领取', async () => {
    vi.stubEnv('BADGE_MINIMUM_TRADES', '1');
    vi.stubEnv('BADGE_TYPE', '7');
    try {
      const badge = deployment.addresses.badge.toLowerCase() as Address;
      expect(await getBadge(db, deployment, address(30))).toEqual({
        badge,
        badgeType: '7',
        eligible: false,
        claimed: false,
      });
      expect(await getBadge(db, deployment, user)).toMatchObject({
        eligible: true,
        claimed: false,
      });
      await db.insert(badges).values({
        ...event(80),
        badge,
        recipient: user,
        badgeType: 7n,
        tokenId: 8n,
      });
      expect(await getBadge(db, deployment, user)).toMatchObject({
        eligible: true,
        claimed: true,
        txHash: hash(80),
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('getTerms 在官方条款更新后返回尚未同意新版本', async () => {
    const { version, contentHash } = readPublishedTerms();
    await db.insert(termsConsents).values({
      chainId,
      address: user,
      version,
      contentHash,
      signature: '0x01',
      acceptedAt: now,
    });
    expect(await getTerms(db, chainId, user, { version, contentHash })).toEqual(
      {
        version,
        accepted: true,
        contentHash,
        acceptedAt: now.toISOString(),
      },
    );
    expect(
      await getTerms(db, chainId, user, {
        version: 'v2',
        contentHash: hash(82),
      }),
    ).toEqual({
      version: 'v2',
      accepted: false,
      contentHash: null,
      acceptedAt: null,
    });
  });

  it('getTerms 不把旧流程写入的错误哈希视为当前官方条款同意', async () => {
    const version = 'v3';
    const storedHash = hash(83);
    vi.stubEnv('TERMS_VERSION', version);
    vi.stubEnv('TERMS_CONTENT_HASH', hash(84));
    try {
      await db.insert(termsConsents).values({
        chainId,
        address: user,
        version,
        contentHash: storedHash,
        signature: '0x01',
        acceptedAt: now,
      });
      expect(await getTerms(db, chainId, user, { version })).toMatchObject({
        accepted: false,
      });
      expect(
        await getTerms(db, chainId, user, { version, contentHash: storedHash }),
      ).toMatchObject({
        accepted: false,
      });
    } finally {
      vi.unstubAllEnvs();
    }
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
  it('用两次买入的移动平均成本核算部分卖出，并保留剩余成本', async () => {
    const trader = address(199);
    const router = deployment.addresses.router.toLowerCase() as Address;
    const history = [
      { id: 100, side: 'buy', quantity: 2n * unit, total: 200_000n },
      { id: 101, side: 'buy', quantity: 3n * unit, total: 800_000n },
      { id: 102, side: 'sell', quantity: 2n * unit, total: 450_000n },
    ] as const;
    for (const { id, side, quantity, total } of history) {
      await db.insert(rawEvents).values([
        {
          ...event(id, current, 0),
          address: first,
          topics: encodeEventTopics({
            abi: ftMarketV2Abi,
            eventName: 'Transfer',
            args: {
              sender: side === 'buy' ? zeroAddress : trader,
              receiver: side === 'buy' ? trader : router,
              id: 1n,
            },
          }) as readonly Hex[],
          data: encodeAbiParameters(
            [{ type: 'address' }, { type: 'uint256' }],
            [router, quantity],
          ),
        },
        { ...event(id, current, 2), address: router, topics: [], data: '0x' },
      ]);
      await db.insert(trades).values({
        ...event(id, current, 2),
        user: trader,
        market: first,
        tokenId: 1n,
        side,
        otAmount: quantity,
        collateralAmount: total,
        protocolFee: 1000n,
        integratorFee: 2000n,
      });
    }
    await db
      .insert(holdings)
      .values({
        chainId,
        market: first,
        address: trader,
        tokenId: 1n,
        amount: 3n * unit,
      });
    const page = readEndpoints.userTrades.response.parse(
      await listTrades(db, chainId, { address: trader }, { limit: '3' }),
    );
    expect(
      page.items.map(({ realizedPnl, realizedReturn }) => [
        realizedPnl,
        realizedReturn,
      ]),
    ).toEqual([
      ['50000', 12.5],
      [null, null],
      [null, null],
    ]);
    const [position] = readEndpoints.userHoldings.response.parse(
      await getHoldings(db, deployment, trader, now),
    );
    expect(position).toMatchObject({
      cost: '600000',
      averageCost: '200000',
      amount: (3n * unit).toString(),
    });
    expect(position?.unrealizedPnl).toBe(
      (BigInt(position!.estimatedValue) - 600_000n).toString(),
    );
  });
});
