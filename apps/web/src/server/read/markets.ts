import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import {
  calMarginalPrice,
  impliedProbabilities,
  powerCurveParams,
  toTokenId,
  toUnixSeconds,
  type Deployment,
} from 'kismet-sdk';
import { toEventSelector, type Address } from 'viem';
import { z } from 'zod';
import {
  addressSchema,
  uintString,
  type ReadQuery,
  type ReadResponse,
} from 'kismet-api';
import { ApiError } from '../api/http';
import type { Database } from '../db/client';
import {
  curveSnapshots,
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
import { marketCreated } from '../indexer/events';
import { decodeCursor, encodeCursor } from './cursor';

type MarketSummary = ReadResponse<'marketList'>['items'][number];
type MarketOutcome = MarketSummary['outcomes'][number];
type MarketStatus = MarketSummary['status'];

const marketCursor = z.strictObject({
  sort: z.enum(['hot', 'closing', 'latest']),
  status: z.string().optional(),
  category: z.string().optional(),
  asOf: z.string().regex(/^[1-9][0-9]{0,9}$/),
  key: uintString,
  market: addressSchema,
});

const eventCursor = z.strictObject({
  block: z.string().regex(/^(?:0|[1-9][0-9]{0,18})$/),
  txIndex: z.number().int().min(0).max(2_147_483_647),
  logIndex: z.number().int().min(0).max(2_147_483_647),
});

const bucketSeconds = {
  '1m': 60n,
  '5m': 300n,
  '15m': 900n,
  '1h': 3600n,
  '1d': 86400n,
};
const maxPriceBuckets = 500n;
const maxPriceSpan = 90n * 86400n;
const marketCreationSignature = toEventSelector(marketCreated);

export function marketStatusSql(asOf: bigint) {
  return sql<MarketStatus>`case
    when ${questions.status} = 'timeout' then 'timeout'
    when ${questions.status} = 'finalised' then 'finalised'
    when ${questions.status} = 'resolved' then 'resolved'
    when ${markets.timestampStart} > ${asOf} then 'upcoming'
    when ${questions.timestampEnd} <= ${asOf} then 'closed'
    else 'trading'
  end`;
}

function marketRows(
  db: Database,
  { chainId, addresses }: Deployment,
  asOf: bigint,
  sort: ReadQuery<'marketList'>['sort'],
  market?: Address,
) {
  const volume = db
    .select({
      market: trades.market,
      // 成交额使用成交记录里的实付或净收款。
      amount: sql<bigint>`sum(${trades.collateralAmount})`
        .mapWith(BigInt)
        .as('volume_amount'),
    })
    .from(trades)
    .where(
      and(
        eq(trades.chainId, chainId),
        gt(trades.blockTimestamp, asOf - 86_400n),
        lte(trades.blockTimestamp, asOf),
        market ? eq(trades.market, market) : undefined,
      ),
    )
    .groupBy(trades.market)
    .as('market_volume');
  const createdMarket = sql<Address>`'0x' || right(${rawEvents.topics} ->> 1, 40)`;
  const creation = db
    .select({
      market: createdMarket.as('created_market'),
      // 两次左移 31 位，保留同一区块内的交易和日志顺序。
      order: sql<bigint>`max((
        ${rawEvents.blockNumber}::numeric * 2147483648 + ${rawEvents.transactionIndex}
      ) * 2147483648 + ${rawEvents.logIndex})`
        .mapWith(BigInt)
        .as('creation_order'),
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.chainId, chainId),
        eq(rawEvents.address, addresses.controller.toLowerCase() as Address),
        sql`${rawEvents.topics} ->> 0 = ${marketCreationSignature}`,
        lte(rawEvents.blockTimestamp, asOf),
      ),
    )
    .groupBy(createdMarket)
    .as('market_creation');
  const status = marketStatusSql(asOf).as('market_status');
  const volume24h = sql<bigint>`coalesce(${volume.amount}, 0)`.mapWith(BigInt);
  const priority = {
    hot: volume24h,
    // 先排当期与未来市场，已过截止的市场按最近结束排序。
    closing: sql<bigint>`case when ${questions.timestampEnd} >= ${asOf}
      then ${questions.timestampEnd}::numeric
      else 9223372036854775808::numeric - ${questions.timestampEnd} end`.mapWith(
      BigInt,
    ),
    latest: sql<bigint>`coalesce(${creation.order}, 0)`.mapWith(BigInt),
  };
  const result = db
    .select({
      market: markets.market,
      questionId: markets.questionId,
      title: questions.title,
      titleTranslations: sql<
        MarketSummary['titleTranslations'] | null
      >`${questionBank.title}`
        .mapWith(questionBank.title)
        .as('title_translations'),
      outcomeTranslations: questionBank.outcomes,
      evidenceRequirements: questionBank.evidenceRequirements,
      imageUri: questions.imageUri,
      category: questionBank.category,
      status,
      timestampStart: markets.timestampStart,
      timestampEnd: questions.timestampEnd,
      volume24h: volume24h.as('volume_24h'),
      pool: markets.totalMarketCap,
      curve: markets.curve,
      collateral: markets.collateral,
      answer: questions.answer,
      resolvedAt: questions.resolvedAt,
      finalisedAt: questions.finalisedAt,
      sortKey: priority[sort].as('market_sort_key'),
    })
    .from(markets)
    .innerJoin(
      questions,
      and(
        eq(markets.chainId, questions.chainId),
        eq(markets.questionId, questions.questionId),
      ),
    )
    .leftJoin(volume, eq(volume.market, markets.market))
    .leftJoin(
      questionBank,
      and(
        eq(questionBank.questionId, markets.questionId),
        eq(questionBank.market, markets.market),
      ),
    );
  if (sort === 'latest')
    result.leftJoin(creation, eq(creation.market, markets.market));
  return result
    .where(
      and(
        eq(markets.chainId, chainId),
        market ? eq(markets.market, market) : undefined,
      ),
    )
    .as('market_results');
}

async function findOutcomes(
  db: Database,
  deployment: Deployment,
  selected: Address[],
) {
  const result = new Map<Address, MarketOutcome[]>();
  if (selected.length === 0) return result;
  const rows = await db
    .select({
      market: markets.market,
      tokenId: outcomes.tokenId,
      name: outcomes.name,
      imageUri: outcomes.imageUri,
      supply: outcomeSupplies.supply,
      curve: curveSnapshots,
    })
    .from(markets)
    .innerJoin(
      outcomes,
      and(
        eq(markets.chainId, outcomes.chainId),
        eq(markets.questionId, outcomes.questionId),
      ),
    )
    .leftJoin(
      outcomeSupplies,
      and(
        eq(outcomeSupplies.chainId, markets.chainId),
        eq(outcomeSupplies.market, markets.market),
        eq(outcomeSupplies.tokenId, outcomes.tokenId),
      ),
    )
    .leftJoin(
      curveSnapshots,
      and(
        eq(curveSnapshots.chainId, markets.chainId),
        eq(curveSnapshots.address, markets.curve),
      ),
    )
    .where(
      and(
        eq(markets.chainId, deployment.chainId),
        inArray(markets.market, selected),
      ),
    )
    .orderBy(asc(markets.market), asc(outcomes.tokenId));
  const defaultCurve = powerCurveParams(deployment.config.curveParams);
  for (const row of rows) {
    const items = result.get(row.market) ?? [];
    const supply = row.supply ?? 0n;
    const price = calMarginalPrice(
      row.curve ? { ...defaultCurve, ...row.curve } : defaultCurve,
      supply,
    );
    items.push({
      tokenId: row.tokenId.toString(),
      name: row.name,
      imageUri: row.imageUri,
      supply: supply.toString(),
      price: price.toString(),
      impliedProbability: '0',
    });
    result.set(row.market, items);
  }
  for (const items of result.values()) {
    const probabilities = impliedProbabilities(
      items.map((item) => BigInt(item.price)),
    );
    items.forEach((item, i) => {
      item.impliedProbability = probabilities[i]!.toString();
    });
  }
  return result;
}

type MarketRow = ReturnType<typeof marketRows>['_']['selectedFields'];

const titleMetadata = z.object({
  zh: z.string().optional(),
  en: z.string().optional(),
  rules: z.string().optional(),
  evidenceRequirements: z.string().optional(),
});

function readTitleMetadata(title: string) {
  if (!title.trimStart().startsWith('{')) return;
  try {
    return titleMetadata.safeParse(JSON.parse(title)).data;
  } catch {
    // 旧题的链上标题也可能恰好以花括号开始。
    return undefined;
  }
}

function summary(
  item: {
    market: Address;
    questionId: MarketSummary['questionId'];
    title: string;
    titleTranslations: MarketSummary['titleTranslations'] | null;
    outcomeTranslations: (typeof questionBank.$inferSelect)['outcomes'] | null;
    pool: bigint;
    imageUri: string;
    category: string | null;
    status: MarketStatus;
    answer: bigint;
    timestampStart: bigint;
    timestampEnd: bigint;
    volume24h: bigint;
  },
  output: MarketOutcome[],
): MarketSummary {
  const metadata = readTitleMetadata(item.title);
  const translations =
    item.titleTranslations ??
    (metadata?.zh && metadata.en
      ? { zh: metadata.zh, en: metadata.en }
      : undefined);
  const names = new Map(
    item.outcomeTranslations?.map((name, index) => [
      toTokenId(index).toString(),
      name,
    ]),
  );
  return {
    market: item.market,
    questionId: item.questionId,
    title: item.title,
    ...(translations && { titleTranslations: translations }),
    pool: item.pool.toString(),
    imageUri: item.imageUri,
    category: item.category,
    status: item.status,
    ...(item.answer !== 0n && { answer: item.answer.toString() }),
    timestampStart: item.timestampStart.toString(),
    timestampEnd: item.timestampEnd.toString(),
    volume24h: item.volume24h.toString(),
    outcomes: output.map((outcome) => {
      const nameTranslations = names.get(outcome.tokenId);
      return nameTranslations ? { ...outcome, nameTranslations } : outcome;
    }),
  };
}

function marketSummaryColumns(table: ReturnType<typeof marketRows>) {
  return {
    market: table.market,
    questionId: table.questionId,
    title: table.title,
    titleTranslations: table.titleTranslations,
    outcomeTranslations: table.outcomeTranslations,
    pool: table.pool,
    imageUri: table.imageUri,
    category: table.category,
    status: table.status,
    answer: table.answer,
    timestampStart: table.timestampStart,
    timestampEnd: table.timestampEnd,
    volume24h: table.volume24h,
  } satisfies Partial<MarketRow>;
}

export async function listMarkets(
  db: Database,
  deployment: Deployment,
  query: ReadQuery<'marketList'>,
  now = new Date(),
): Promise<ReadResponse<'marketList'>> {
  const after = query.cursor ? decodeCursor(query.cursor, marketCursor) : null;
  if (
    after &&
    (after.status !== query.status ||
      after.category !== query.category ||
      after.sort !== query.sort)
  ) {
    throw new ApiError(400, 'INVALID_CURSOR', '分页游标与市场筛选条件不匹配');
  }
  const asOf = after ? BigInt(after.asOf) : toUnixSeconds(now);
  const table = marketRows(db, deployment, asOf, query.sort);
  const ascending = query.sort === 'closing';
  const limit = Number(query.limit);
  const key = after ? BigInt(after.key) : null;
  const selected = await db
    .select({ ...marketSummaryColumns(table), sortKey: table.sortKey })
    .from(table)
    .where(
      and(
        query.status ? eq(table.status, query.status) : undefined,
        query.category ? eq(table.category, query.category) : undefined,
        after && key !== null
          ? or(
              sql`${table.sortKey} ${ascending ? sql`>` : sql`<`} ${key}`,
              and(
                eq(table.sortKey, key),
                sql`${table.market} > ${after.market}`,
              ),
            )
          : undefined,
      ),
    )
    .orderBy(
      ascending ? asc(table.sortKey) : desc(table.sortKey),
      asc(table.market),
    )
    .limit(limit + 1);
  const page = selected.slice(0, limit);
  const output = await findOutcomes(
    db,
    deployment,
    page.map((item) => item.market),
  );
  const categories = after
    ? undefined
    : await db
        .selectDistinct({ category: questionBank.category })
        .from(questionBank)
        .innerJoin(
          markets,
          and(
            eq(markets.market, questionBank.market),
            eq(markets.questionId, questionBank.questionId),
            eq(markets.chainId, deployment.chainId),
          ),
        )
        .orderBy(asc(questionBank.category));
  const last = selected.length > limit ? page.at(-1) : undefined;
  return {
    ...(categories && {
      categories: categories.map(({ category }) => category),
    }),
    items: page.map((row) => summary(row, output.get(row.market) ?? [])),
    nextCursor: last
      ? encodeCursor({
          sort: query.sort,
          status: query.status,
          category: query.category,
          asOf: asOf.toString(),
          key: last.sortKey.toString(),
          market: last.market,
        })
      : null,
  };
}

export async function getMarket(
  db: Database,
  deployment: Deployment,
  market: Address,
  now = new Date(),
): Promise<ReadResponse<'marketDetails'>> {
  const table = marketRows(db, deployment, toUnixSeconds(now), 'hot', market);
  const [row] = await db
    .select({
      ...marketSummaryColumns(table),
      evidenceRequirements: table.evidenceRequirements,
      curve: table.curve,
      collateral: table.collateral,
      resolvedAt: table.resolvedAt,
      finalisedAt: table.finalisedAt,
    })
    .from(table)
    .limit(1);
  if (!row) throw new ApiError(404, 'MARKET_NOT_FOUND', '市场不存在');
  const {
    evidenceRequirements,
    curve,
    collateral,
    answer,
    resolvedAt,
    finalisedAt,
    ...marketRow
  } = row;
  const [output, evidence] = await Promise.all([
    findOutcomes(db, deployment, [market]),
    resolvedAt !== null && row.status !== 'timeout'
      ? db
          .select({ uri: resolutions.evidenceUri })
          .from(resolutions)
          .where(
            and(
              eq(resolutions.chainId, deployment.chainId),
              eq(resolutions.questionId, row.questionId),
              inArray(resolutions.kind, ['resolve', 'emergency']),
            ),
          )
          .orderBy(
            desc(resolutions.blockNumber),
            desc(resolutions.transactionIndex),
            desc(resolutions.logIndex),
          )
          .limit(1)
      : Promise.resolve([]),
  ]);
  const metadata = readTitleMetadata(row.title);
  const requirements =
    evidenceRequirements?.trim() || metadata?.evidenceRequirements?.trim();
  const rules = metadata?.rules?.trim();
  return {
    ...summary({ ...marketRow, answer }, output.get(market) ?? []),
    ...(requirements && { evidenceRequirements: requirements }),
    ...(rules && { rules }),
    curve,
    collateral,
    pool: row.pool.toString(),
    resolution: {
      answer: answer.toString(),
      evidenceUri: evidence[0]?.uri ?? null,
      resolvedAt: resolvedAt?.toString() ?? null,
      disputeWindowEndsAt:
        resolvedAt === null
          ? null
          : (resolvedAt + BigInt(deployment.config.disputeWindow)).toString(),
      finalisedAt: finalisedAt?.toString() ?? null,
    },
  };
}

async function requireMarket(db: Database, chainId: number, market: Address) {
  const [row] = await db
    .select({ questionId: markets.questionId })
    .from(markets)
    .where(and(eq(markets.chainId, chainId), eq(markets.market, market)))
    .limit(1);
  if (!row) throw new ApiError(404, 'MARKET_NOT_FOUND', '市场不存在');
  return row;
}

export async function getPriceHistory(
  db: Database,
  chainId: number,
  market: Address,
  query: ReadQuery<'priceHistory'>,
  now = new Date(),
): Promise<ReadResponse<'priceHistory'>> {
  const seconds = bucketSeconds[query.granularity];
  const to = query.to ? BigInt(query.to) : toUnixSeconds(now) + 1n;
  const fullBuckets = seconds * (maxPriceBuckets - 1n);
  const lookback = fullBuckets < 86400n ? fullBuckets : 86400n;
  const from = query.from
    ? BigInt(query.from)
    : to > lookback
      ? to - lookback
      : 0n;
  if (
    from >= to ||
    to - from > maxPriceSpan ||
    (to - 1n) / seconds - from / seconds >= maxPriceBuckets
  ) {
    throw new ApiError(
      400,
      'INVALID_TIME_RANGE',
      '价格历史时间区间无效或超出粒度上限',
    );
  }
  const { questionId } = await requireMarket(db, chainId, market);
  const tokenId = BigInt(query.tokenId);
  const [outcome] = await db
    .select({ id: outcomes.tokenId })
    .from(outcomes)
    .where(
      and(
        eq(outcomes.chainId, chainId),
        eq(outcomes.questionId, questionId),
        eq(outcomes.tokenId, tokenId),
      ),
    )
    .limit(1);
  if (!outcome) throw new ApiError(404, 'OUTCOME_NOT_FOUND', '结果不存在');

  // 以 UTC Unix 秒对齐窗口。每个桶取链上顺序最后一个价格点。
  const bucketSize = sql.raw(seconds.toString());
  const bucket =
    sql<bigint>`(${pricePoints.blockTimestamp} / ${bucketSize}) * ${bucketSize}`.mapWith(
      BigInt,
    );
  const rows = await db
    .selectDistinctOn([bucket], {
      bucketStart: bucket,
      supply: pricePoints.supply,
      price: pricePoints.price,
    })
    .from(pricePoints)
    .where(
      and(
        eq(pricePoints.chainId, chainId),
        eq(pricePoints.market, market),
        eq(pricePoints.tokenId, tokenId),
        gte(pricePoints.blockTimestamp, from),
        lt(pricePoints.blockTimestamp, to),
      ),
    )
    .orderBy(
      asc(bucket),
      desc(pricePoints.blockNumber),
      desc(pricePoints.transactionIndex),
      desc(pricePoints.logIndex),
    );
  return {
    market,
    tokenId: query.tokenId,
    granularity: query.granularity,
    from: from.toString(),
    to: to.toString(),
    points: rows.map((row) => ({
      bucketStart: row.bucketStart.toString(),
      supply: row.supply.toString(),
      price: row.price.toString(),
    })),
  };
}

export async function listTrades(
  db: Database,
  chainId: number,
  scope: { market: Address } | { address: Address },
  query: ReadQuery<'marketTrades'>,
): Promise<ReadResponse<'marketTrades'>> {
  const after = query.cursor ? decodeCursor(query.cursor, eventCursor) : null;
  if (after && BigInt(after.block) > 9_223_372_036_854_775_807n) {
    throw new ApiError(400, 'INVALID_CURSOR', '分页游标区块超出范围');
  }
  if ('market' in scope) await requireMarket(db, chainId, scope.market);
  const limit = Number(query.limit);
  const rows = await db
    .select()
    .from(trades)
    .where(
      and(
        eq(trades.chainId, chainId),
        'market' in scope
          ? eq(trades.market, scope.market)
          : eq(trades.user, scope.address),
        after
          ? sql`(${trades.blockNumber}, ${trades.transactionIndex}, ${trades.logIndex}) <
      (${BigInt(after.block)}::bigint, ${after.txIndex}::integer, ${after.logIndex}::integer)`
          : undefined,
      ),
    )
    .orderBy(
      desc(trades.blockNumber),
      desc(trades.transactionIndex),
      desc(trades.logIndex),
    )
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = rows.length > limit ? page.at(-1) : undefined;
  return {
    items: page.map((row) => ({
      txHash: row.txHash,
      logIndex: row.logIndex,
      market: row.market,
      user: row.user,
      side: row.side,
      blockNumber: row.blockNumber.toString(),
      blockTimestamp: row.blockTimestamp.toString(),
      tokenId: row.tokenId.toString(),
      collateralAmount: row.collateralAmount.toString(),
      protocolFee: row.protocolFee.toString(),
      integratorFee: row.integratorFee.toString(),
      otAmount: row.otAmount.toString(),
    })),
    nextCursor: last
      ? encodeCursor({
          block: last.blockNumber.toString(),
          txIndex: last.transactionIndex,
          logIndex: last.logIndex,
        })
      : null,
  };
}
