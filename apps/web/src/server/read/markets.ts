import {
  allowedMarketImage,
  chainMarketImage,
  marketImageHosts,
} from 'kismet-api';
import { pnlReturn } from '../../lib/pnl';
import { readPnlLedger, tradeEventKey } from '../points/holdings';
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
import { marketCreated } from '../indexer/events';
import {
  marketCap,
  marketShare,
  potentialMultiple,
  priceChange,
} from '../../lib/market-data';
import { decodeCursor, encodeCursor } from './cursor';

type MarketSummary = ReadResponse<'marketList'>['items'][number];
type MarketOutcome = MarketSummary['outcomes'][number];
type MarketStatus = MarketSummary['status'];

const marketCursor = z.strictObject({
  sort: z.enum(['hot', 'closing', 'latest']),
  status: z.string().optional(),
  category: z.string().optional(),
  q: z.string().optional(),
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
  '1w': 604800n,
  '30d': 2592000n,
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
      amount:
        sql<bigint>`sum(${trades.collateralAmount}) filter (where ${trades.blockTimestamp} > ${asOf - 86_400n})`
          .mapWith(BigInt)
          .as('volume_amount'),
      total: sql<bigint>`sum(${trades.collateralAmount})`
        .mapWith(BigInt)
        .as('volume_total'),
    })
    .from(trades)
    .where(
      and(
        eq(trades.chainId, chainId),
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
      bankImageUri: sql<string | null>`${questionBank.imageUri}`.as(
        'bank_image_uri',
      ),
      category: questionBank.category,
      status,
      timestampStart: markets.timestampStart,
      timestampEnd: questions.timestampEnd,
      volume24h: volume24h.as('volume_24h'),
      volumeTotal: sql<bigint>`coalesce(${volume.total}, 0)`
        .mapWith(BigInt)
        .as('total_volume'),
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
  asOf: bigint,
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
      baseline: sql<bigint | null>`(
        select ${pricePoints.price} from ${pricePoints}
        where ${pricePoints.chainId} = ${markets.chainId}
          and ${pricePoints.market} = ${markets.market}
          and ${pricePoints.tokenId} = ${outcomes.tokenId}
          and ${pricePoints.blockTimestamp} <= greatest(${asOf - 86_400n}::bigint, least(${markets.timestampStart}, ${asOf}::bigint))
        order by ${pricePoints.blockTimestamp} desc, ${pricePoints.blockNumber} desc,
          ${pricePoints.transactionIndex} desc, ${pricePoints.logIndex} desc
        limit 1
      )`.mapWith(BigInt),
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
  const imageHosts = marketImageHosts(process.env.MARKET_IMAGE_HOSTS);
  for (const row of rows) {
    const items = result.get(row.market) ?? [];
    const supply = row.supply ?? 0n;
    const curve = row.curve ? { ...defaultCurve, ...row.curve } : defaultCurve;
    const price = calMarginalPrice(curve, supply);
    items.push({
      tokenId: row.tokenId.toString(),
      name: row.name,
      imageUri: chainMarketImage(row.imageUri, imageHosts) ?? '',
      supply: supply.toString(),
      price: price.toString(),
      impliedProbability: '0',
      marketCap: marketCap(supply, price).toString(),
      potentialMultiple: null,
      change24h: priceChange(
        price,
        row.baseline ?? calMarginalPrice(curve, 0n),
      ),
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
    bankImageUri: string | null;
    category: string | null;
    status: MarketStatus;
    answer: bigint;
    timestampStart: bigint;
    timestampEnd: bigint;
    volume24h: bigint;
    volumeTotal: bigint;
  },
  output: MarketOutcome[],
): MarketSummary {
  const metadata = readTitleMetadata(item.title);
  const imageHosts = marketImageHosts(process.env.MARKET_IMAGE_HOSTS);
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
    imageUri:
      chainMarketImage(item.imageUri, imageHosts) ??
      allowedMarketImage(item.bankImageUri ?? '', imageHosts) ??
      '',
    category: item.category,
    status: item.status,
    ...(item.answer !== 0n && { answer: item.answer.toString() }),
    timestampStart: item.timestampStart.toString(),
    timestampEnd: item.timestampEnd.toString(),
    volume24h: item.volume24h.toString(),
    volumeTotal: item.volumeTotal.toString(),
    totalMarketCap: output
      .reduce((sum, result) => sum + BigInt(result.marketCap), 0n)
      .toString(),
    outcomes: output.map((outcome) => {
      const nameTranslations = names.get(outcome.tokenId);
      return {
        ...outcome,
        ...(nameTranslations && { nameTranslations }),
        potentialMultiple: potentialMultiple(
          item.pool,
          BigInt(outcome.marketCap),
        ),
      };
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
    bankImageUri: table.bankImageUri,
    category: table.category,
    status: table.status,
    answer: table.answer,
    timestampStart: table.timestampStart,
    timestampEnd: table.timestampEnd,
    volume24h: table.volume24h,
    volumeTotal: table.volumeTotal,
  } satisfies Partial<MarketRow>;
}

type MarketFilters = Pick<ReadQuery<'marketList'>, 'q' | 'category' | 'status'>;

function marketFilters(
  table: ReturnType<typeof marketRows>,
  { q, category, status }: MarketFilters,
) {
  return and(
    status ? eq(table.status, status) : undefined,
    category ? eq(table.category, category) : undefined,
    q
      ? sql`exists (
      select 1 from unnest(array[${table.title}, ${table.titleTranslations}->>'zh', ${table.titleTranslations}->>'en']) as title_candidate
      where strpos(lower(title_candidate), lower(${q})) > 0
    )`
      : undefined,
  );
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
      after.sort !== query.sort ||
      after.q !== query.q)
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
        marketFilters(table, query),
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
    asOf,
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
  const total = after
    ? undefined
    : (
        await db
          .select({
            pool: sql<bigint>`coalesce(sum(${markets.totalMarketCap}), 0)`.mapWith(
              BigInt,
            ),
          })
          .from(markets)
          .where(eq(markets.chainId, deployment.chainId))
      )[0];
  const last = selected.length > limit ? page.at(-1) : undefined;
  return {
    ...(total && { totalPool: total.pool.toString() }),
    ...(categories && {
      categories: categories.map(({ category }) => category),
    }),
    items: page.map((row) => summary(row, output.get(row.market) ?? [])),
    nextCursor: last
      ? encodeCursor({
          sort: query.sort,
          status: query.status,
          category: query.category,
          q: query.q,
          asOf: asOf.toString(),
          key: last.sortKey.toString(),
          market: last.market,
        })
      : null,
  };
}

const outcomeCursor = marketCursor
  .omit({ sort: true })
  .extend({ tokenId: uintString });

export async function listMarketOutcomes(
  db: Database,
  deployment: Deployment,
  query: ReadQuery<'marketOutcomes'>,
  now = new Date(),
): Promise<ReadResponse<'marketOutcomes'>> {
  const after = query.cursor
    ? decodeCursor(query.cursor, outcomeCursor)
    : undefined;
  if (
    after &&
    (after.q !== query.q ||
      after.category !== query.category ||
      after.status !== query.status)
  )
    throw new ApiError(400, 'INVALID_CURSOR', '分页游标与结果筛选条件不匹配');
  const asOf = after ? BigInt(after.asOf) : toUnixSeconds(now);
  const table = marketRows(db, deployment, asOf, 'hot');
  const rows = await db
    .select(marketSummaryColumns(table))
    .from(table)
    .where(marketFilters(table, query));
  const outcomes = new Map<Address, MarketOutcome[]>();
  // 按批生成曲线指标，限制同一条数据库查询的参数总数。
  for (let offset = 0; offset < rows.length; offset += 500) {
    const addresses = rows.slice(offset, offset + 500).map((row) => row.market);
    const batch = await findOutcomes(db, deployment, addresses, asOf);
    for (const [market, items] of batch) outcomes.set(market, items);
  }
  const ranked = rows
    .flatMap((row) => {
      const {
        market,
        title,
        titleTranslations,
        category,
        imageUri,
        status,
        outcomes: items,
      } = summary(row, outcomes.get(row.market) ?? []);
      return items.map((outcome) => ({
        market: { market, title, titleTranslations, category, imageUri, status },
        outcome,
      }));
    })
    .sort((a, b) => {
      const diff = BigInt(b.outcome.marketCap) - BigInt(a.outcome.marketCap);
      return diff > 0n
        ? 1
        : diff < 0n
          ? -1
          : a.market.market.localeCompare(b.market.market) ||
            a.outcome.tokenId.localeCompare(b.outcome.tokenId);
    });
  const previousCap = after && BigInt(after.key);
  const remainder =
    after && previousCap !== undefined
      ? ranked.filter(({ market, outcome }) => {
          const cap = BigInt(outcome.marketCap);
          return (
            cap < previousCap ||
            (cap === previousCap &&
              (market.market > after.market ||
                (market.market === after.market &&
                  outcome.tokenId.localeCompare(after.tokenId) > 0)))
          );
        })
      : ranked;
  const limit = Number(query.limit);
  const items = remainder.slice(0, limit);
  const last = remainder.length > limit ? items.at(-1) : undefined;
  return {
    items,
    nextCursor: last
      ? encodeCursor({
          q: query.q,
          category: query.category,
          status: query.status,
          asOf: asOf.toString(),
          key: last.outcome.marketCap,
          market: last.market.market,
          tokenId: last.outcome.tokenId,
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
    findOutcomes(db, deployment, [market], toUnixSeconds(now)),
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

export async function listMarketHolders(
  db: Database,
  chainId: number,
  market: Address,
  query: ReadQuery<'marketHolders'>,
): Promise<ReadResponse<'marketHolders'>> {
  const { questionId } = await requireMarket(db, chainId, market);
  const ranked = db
    .select({
      tokenId: holdings.tokenId,
      address: holdings.address,
      amount: holdings.amount,
      rank: sql<number>`row_number() over (
      partition by ${holdings.tokenId} order by ${holdings.amount} desc, ${holdings.address}
    )`.as('holder_rank'),
    })
    .from(holdings)
    .where(
      and(
        eq(holdings.chainId, chainId),
        eq(holdings.market, market),
        gt(holdings.amount, 0n),
      ),
    )
    .as('ranked_holders');
  const rows = await db
    .select({
      tokenId: outcomes.tokenId,
      supply: outcomeSupplies.supply,
      address: ranked.address,
      amount: ranked.amount,
    })
    .from(outcomes)
    .leftJoin(
      outcomeSupplies,
      and(
        eq(outcomeSupplies.chainId, chainId),
        eq(outcomeSupplies.market, market),
        eq(outcomeSupplies.tokenId, outcomes.tokenId),
      ),
    )
    .leftJoin(
      ranked,
      and(
        eq(ranked.tokenId, outcomes.tokenId),
        lte(ranked.rank, Number(query.limit)),
      ),
    )
    .where(
      and(eq(outcomes.chainId, chainId), eq(outcomes.questionId, questionId)),
    )
    .orderBy(asc(outcomes.tokenId), asc(ranked.rank));
  const groups = new Map<
    string,
    ReadResponse<'marketHolders'>['outcomes'][number]
  >();
  for (const row of rows) {
    const tokenId = row.tokenId.toString();
    const group = groups.get(tokenId) ?? { tokenId, holders: [] };
    if (row.address && row.amount !== null)
      group.holders.push({
        address: row.address,
        amount: row.amount.toString(),
        share: marketShare(row.amount, row.supply ?? 0n).toString(),
      });
    groups.set(tokenId, group);
  }
  return { outcomes: [...groups.values()] };
}

export async function listRelatedMarkets(
  db: Database,
  deployment: Deployment,
  market: Address,
  now = new Date(),
): Promise<ReadResponse<'relatedMarkets'>> {
  const { questionId } = await requireMarket(db, deployment.chainId, market);
  const [metadata] = await db
    .select({ category: questionBank.category })
    .from(questionBank)
    .where(
      and(
        eq(questionBank.market, market),
        eq(questionBank.questionId, questionId),
      ),
    )
    .limit(1);
  if (!metadata) return { items: [] };
  const list = await listMarkets(
    db,
    deployment,
    { sort: 'hot', limit: '7', category: metadata.category },
    now,
  );
  return {
    items: list.items.filter((item) => item.market !== market).slice(0, 6),
  };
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
    (seconds < 86400n && to - from > maxPriceSpan) ||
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
  const scope = and(
    eq(pricePoints.chainId, chainId),
    eq(pricePoints.market, market),
    eq(pricePoints.tokenId, tokenId),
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
        scope,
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
  const [prior] =
    query.carry && rows[0]?.bucketStart !== (from / seconds) * seconds
      ? await db
          .select({ price: pricePoints.price, supply: pricePoints.supply })
          .from(pricePoints)
          .where(and(scope, lt(pricePoints.blockTimestamp, from)))
          .orderBy(
            desc(pricePoints.blockTimestamp),
            desc(pricePoints.blockNumber),
            desc(pricePoints.transactionIndex),
            desc(pricePoints.logIndex),
          )
          .limit(1)
      : [];
  if (prior) rows.unshift({ ...prior, bucketStart: from });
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
  // Market 在 Router 成交日志之前记录成交后的供应与边际价格。
  const tradePoint = db
    .select({
      supply: pricePoints.supply,
      price: pricePoints.price,
    })
    .from(pricePoints)
    .where(
      and(
        eq(pricePoints.chainId, trades.chainId),
        eq(pricePoints.txHash, trades.txHash),
        eq(pricePoints.market, trades.market),
        eq(pricePoints.tokenId, trades.tokenId),
        lt(pricePoints.logIndex, trades.logIndex),
      ),
    )
    .orderBy(desc(pricePoints.logIndex))
    .limit(1)
    .as('trade_point');
  const rows = await db
    .select({
      trade: trades,
      point: { supply: tradePoint.supply, price: tradePoint.price },
    })
    .from(trades)
    .leftJoinLateral(tradePoint, sql`true`)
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
  const last = rows.length > limit ? page.at(-1)?.trade : undefined;
  const sold = page.filter(({ trade }) => trade.side === 'sell');
  const ledger = sold.length
    ? await readPnlLedger(
        db,
        chainId,
        [...new Set(sold.map(({ trade }) => trade.user))],
        [...new Set(sold.map(({ trade }) => trade.market))],
        sold[0]!.trade.blockNumber,
      )
    : undefined;
  return {
    items: page.map(({ trade: row, point }) => {
      const realized = ledger?.sales.get(tradeEventKey(row));
      return {
        realizedPnl: realized?.value.toString() ?? null,
        realizedReturn: realized
          ? pnlReturn(realized.value, realized.cost)
          : null,
        ...(point && {
          marketCap: marketCap(point.supply, point.price).toString(),
        }),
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
      };
    }),
    nextCursor: last
      ? encodeCursor({
          block: last.blockNumber.toString(),
          txIndex: last.transactionIndex,
          logIndex: last.logIndex,
        })
      : null,
  };
}
