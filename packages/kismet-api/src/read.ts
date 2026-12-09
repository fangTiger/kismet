import { z } from 'zod';
import {
  addressSchema,
  hashSchema,
  minBlockQuery,
  uintString,
  type Endpoint,
} from './common.js';

const emptyQuery = z.strictObject({});
const emptyParams = z.strictObject({});
const marketParams = z.strictObject({ market: addressSchema });
const userParams = z.strictObject({ address: addressSchema });
const unixSecond = z.string().regex(/^(0|[1-9][0-9]{0,9})$/);
const weekDate = z.iso
  .date()
  .refine(
    (value) => new Date(`${value}T00:00:00Z`).getUTCDay() === 4,
    '周起始日必须是 UTC 周四',
  );
const cursor = z
  .string()
  .min(1)
  .max(1024)
  .regex(/^[A-Za-z0-9_-]+$/);
const limit = z
  .string()
  .regex(/^(?:[1-9]|[1-4][0-9]|50)$/)
  .default('25');
const pagedQuery = z.strictObject({ cursor: cursor.optional(), limit });
const userPageQuery = minBlockQuery.extend(pagedQuery.shape).strict();
const category = z.string().min(1).max(100);
const marketStatus = z.enum([
  'upcoming',
  'trading',
  'closed',
  'resolved',
  'finalised',
  'timeout',
]);
const marketSort = z.enum(['hot', 'closing', 'latest']);
const marketFilters = {
  status: marketStatus.optional(),
  category: category.optional(),
  q: z.string().trim().min(1).max(120).optional(),
};
export const priceGranularitySchema = z.enum([
  '1m',
  '5m',
  '15m',
  '1h',
  '1d',
  '1w',
  '30d',
]);

const localizedText = z.object({ zh: z.string(), en: z.string() });
const marketOutcome = z.object({
  tokenId: uintString,
  name: z.string(),
  nameTranslations: localizedText.optional(),
  imageUri: z.string(),
  supply: uintString,
  price: uintString.describe('每枚 OT 的边际价格，以 18 位精度表示'),
  marketCap: uintString.describe(
    '供应量乘边际价格，向下取整为六位 USDC 最小单位',
  ),
  potentialMultiple: z
    .number()
    .nonnegative()
    .nullable()
    .describe('奖池除以结果市值，零市值时为空'),
  change24h: z
    .number()
    .nullable()
    .describe('边际价格相对 24 小时前或开盘价的变化，单位为百分点'),
  impliedProbability: uintString.describe(
    '边际价格在各结果价格总和中的份额，10^18 表示 100%',
  ),
});
const marketSummary = z.object({
  market: addressSchema,
  questionId: hashSchema,
  title: z.string(),
  titleTranslations: localizedText.optional(),
  imageUri: z.string(),
  category: category.nullable(),
  status: marketStatus,
  timestampStart: uintString,
  timestampEnd: uintString,
  volume24h: uintString,
  volumeTotal: uintString.describe('累计成交额，六位 USDC 最小单位'),
  totalMarketCap: uintString.describe('各结果市值合计，六位 USDC 最小单位'),
  pool: uintString.optional(),
  answer: uintString.optional().describe('判定结果的位掩码'),
  outcomes: z.array(marketOutcome),
});
const marketDetails = marketSummary.extend({
  curve: addressSchema,
  collateral: addressSchema,
  pool: uintString,
  rules: z.string().optional(),
  evidenceRequirements: z.string().optional(),
  resolution: z.object({
    answer: uintString,
    evidenceUri: z.string().nullable(),
    resolvedAt: uintString.nullable(),
    disputeWindowEndsAt: uintString.nullable(),
    finalisedAt: uintString.nullable(),
  }),
});
const signedAmount = z.string().regex(/^-?(?:0|[1-9][0-9]*)$/);
const trade = z.object({
  txHash: hashSchema,
  logIndex: z.number().int().nonnegative(),
  blockNumber: uintString,
  blockTimestamp: uintString,
  market: addressSchema,
  tokenId: uintString,
  user: addressSchema,
  side: z.enum(['buy', 'sell']),
  collateralAmount: uintString,
  protocolFee: uintString,
  integratorFee: uintString,
  otAmount: uintString,
  realizedPnl: signedAmount
    .nullable()
    .optional()
    .describe('已实现盈亏，六位 USDC 最小单位'),
  realizedReturn: z
    .number()
    .nullable()
    .optional()
    .describe('已实现收益率，单位为百分点'),
  marketCap: uintString
    .optional()
    .describe(
      '成交后的结果市值，六位 USDC 最小单位。取同一交易的成交后供应和边际价格，缺少对应快照时省略',
    ),
});
const holding = z.object({
  market: addressSchema,
  title: z.string(),
  status: marketStatus,
  tokenId: uintString,
  name: z.string(),
  amount: uintString,
  averageCost: uintString.describe(
    '每枚 OT 的持仓成本，以 USDC 最小单位向下取整',
  ),
  cost: uintString.describe('持仓总成本，以 USDC 最小单位表示'),
  marginalPrice: uintString,
  unrealizedPnl: signedAmount
    .optional()
    .describe('未实现盈亏，六位 USDC 最小单位'),
  unrealizedReturn: z
    .number()
    .nullable()
    .optional()
    .describe('未实现收益率，单位为百分点'),
  estimatedValue: uintString.describe(
    '基于边际价格的持仓估值，以 USDC 最小单位向下取整',
  ),
});
const claimable = z.object({
  market: addressSchema,
  title: z.string(),
  status: z.enum(['finalised', 'timeout']),
  winningOt: uintString,
  remainingWinningSupply: uintString,
  pool: uintString,
  estimatedPayout: uintString.describe(
    '按当前奖池及剩余获胜 OT 供应计算的预估领取额，以 USDC 最小单位表示',
  ),
  outcomes: z.array(z.object({ tokenId: uintString, amount: uintString })),
});
const xpWeek = z.object({
  week: weekDate,
  ruleVersion: z.string(),
  estimated: z.boolean(),
  volume: uintString,
  holdingScore: uintString,
  blitzXp: uintString.describe('已包含在活动 XP 内的 Blitz 贡献'),
  xp: uintString,
  referralXp: uintString,
  totalXp: uintString,
});
const xpRules = z.object({
  version: z.string(),
  volumeWeight: uintString,
  holdingWeight: uintString,
  volumeCap: uintString,
  holdingCap: uintString,
  blitzWeight: uintString.optional(),
  blitzCap: uintString.optional().describe('Blitz 每周计分额上限，六位 USDC 最小单位'),
  referralThreshold: uintString,
  referralBps: z.number().int().min(0).max(10_000),
  referralCap: uintString,
  effectiveAt: z.string(),
});
const leaderboardEntry = z.object({
  rank: z.number().int().positive(),
  address: z.string().regex(/^0x[a-f0-9]{4}…[a-f0-9]{4}$/),
  shareId: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .describe('用于共享排名的不透明地址标识'),
  displayName: z.string().min(1).optional(),
  weekDelta: signedAmount.nullable(),
  previousWeekDelta: signedAmount.nullable(),
  xp: uintString,
  referralXp: uintString,
  totalXp: uintString,
});

function pageOf<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item).max(50),
    nextCursor: cursor.nullable(),
  });
}

export const readEndpoints = {
  marketList: {
    path: '/api/markets',
    method: 'get',
    params: emptyParams,
    query: pagedQuery.extend({
      sort: marketSort.default('hot'),
      ...marketFilters,
    }),
    response: pageOf(marketSummary).extend({
      categories: z.array(category).optional(),
      totalPool: uintString
        .optional()
        .describe('全站当前奖池合计，六位 USDC 最小单位'),
    }),
  },
  marketOutcomes: {
    path: '/api/markets/outcomes',
    method: 'get',
    params: emptyParams,
    query: pagedQuery.extend(marketFilters),
    response: pageOf(
      z.object({
        market: marketSummary.pick({
          market: true,
          title: true,
          titleTranslations: true,
          category: true,
          imageUri: true,
          status: true,
        }).partial({ category: true }),
        outcome: marketOutcome,
      }),
    ),
  },
  marketDetails: {
    path: '/api/markets/{market}',
    method: 'get',
    params: marketParams,
    query: emptyQuery,
    response: marketDetails,
  },
  marketHolders: {
    path: '/api/markets/{market}/holders',
    method: 'get',
    params: marketParams,
    query: z.strictObject({ limit }),
    response: z.object({
      outcomes: z.array(
        z.object({
          tokenId: uintString,
          holders: z
            .array(
              z.object({
                address: addressSchema,
                amount: uintString,
                share: uintString.describe(
                  '持仓占结果供应的份额，10^18 表示 100%',
                ),
              }),
            )
            .max(50),
        }),
      ),
    }),
  },
  relatedMarkets: {
    path: '/api/markets/{market}/related',
    method: 'get',
    params: marketParams,
    query: emptyQuery,
    response: z.object({ items: z.array(marketSummary).max(6) }),
  },
  priceHistory: {
    path: '/api/markets/{market}/prices',
    method: 'get',
    params: marketParams,
    query: minBlockQuery
      .extend({
        tokenId: uintString,
        granularity: priceGranularitySchema.default('1h'),
        from: unixSecond.optional(),
        to: unixSecond.optional(),
        carry: z.literal('true').optional(),
      })
      .strict(),
    response: z.object({
      market: addressSchema,
      tokenId: uintString,
      granularity: priceGranularitySchema,
      from: uintString,
      to: uintString,
      points: z
        .array(
          z.object({
            bucketStart: uintString,
            supply: uintString,
            price: uintString,
          }),
        )
        .max(500),
    }),
  },
  marketTrades: {
    path: '/api/markets/{market}/trades',
    method: 'get',
    params: marketParams,
    query: userPageQuery,
    response: pageOf(trade),
  },
  userHoldings: {
    path: '/api/users/{address}/holdings',
    method: 'get',
    params: userParams,
    query: minBlockQuery.strict(),
    response: z.array(holding),
  },
  userClaimable: {
    path: '/api/users/{address}/claimable',
    method: 'get',
    params: userParams,
    query: minBlockQuery.strict(),
    response: z.array(claimable),
  },
  userTrades: {
    path: '/api/users/{address}/trades',
    method: 'get',
    params: userParams,
    query: userPageQuery,
    response: pageOf(trade),
  },
  userXp: {
    path: '/api/users/{address}/xp',
    method: 'get',
    params: userParams,
    query: minBlockQuery.extend({ week: weekDate.optional() }).strict(),
    response: z.object({
      totalXp: uintString,
      weeks: z.array(xpWeek),
      currentRules: xpRules,
      notice: z.string(),
    }),
  },
  userInvites: {
    path: '/api/users/{address}/invites',
    method: 'get',
    params: userParams,
    query: minBlockQuery.strict(),
    response: z.object({
      code: z.string().nullable(),
      bound: z.boolean(),
      bindingValid: z.boolean(),
      invited: z.number().int().nonnegative(),
      validInvitees: z.number().int().nonnegative(),
      referralXp: uintString,
    }),
  },
  userBadge: {
    path: '/api/users/{address}/badge',
    method: 'get',
    params: userParams,
    query: minBlockQuery.strict(),
    response: z.object({
      badge: addressSchema,
      badgeType: uintString,
      eligible: z.boolean(),
      claimed: z.boolean(),
      txHash: hashSchema.optional(),
    }),
  },
  userTerms: {
    path: '/api/users/{address}/terms',
    method: 'get',
    params: userParams,
    query: minBlockQuery
      .extend({
        version: z.string().min(1).max(100),
        contentHash: hashSchema.optional(),
      })
      .strict(),
    response: z.object({
      version: z.string(),
      accepted: z.boolean(),
      contentHash: hashSchema.nullable(),
      acceptedAt: z.iso.datetime().nullable(),
    }),
  },
  leaderboard: {
    path: '/api/leaderboard',
    method: 'get',
    params: emptyParams,
    query: z.strictObject({
      scope: z.enum(['week', 'total']).default('week'),
      week: weekDate.optional(),
      viewer: addressSchema.optional().describe('用于在脱敏榜单中定位当前钱包'),
    }),
    response: z.object({
      scope: z.enum(['week', 'total']),
      week: weekDate.nullable(),
      ruleVersion: z.string().nullable(),
      estimated: z.boolean(),
      notice: z.string(),
      entries: z.array(leaderboardEntry).max(100),
      viewerRank: z.number().int().positive().optional(),
      viewerEntry: leaderboardEntry.optional(),
      currentWeek: weekDate,
      settledWeeks: z.array(weekDate),
      distributedXp: uintString,
      currentWeekEstimatedXp: uintString,
      rankedTraders: z.number().int().nonnegative(),
      lastSettledAt: z.iso.datetime().nullable(),
    }),
  },
  xpRules: {
    path: '/api/xp/rules',
    method: 'get',
    params: emptyParams,
    query: z.strictObject({ week: weekDate.optional() }),
    response: z.object({
      week: weekDate,
      estimated: z.boolean(),
      rules: xpRules,
      settlesAfter: z.iso.datetime(),
      settledAt: z.iso.datetime().nullable(),
      configChecksum: hashSchema.nullable(),
      indexedBlock: uintString.nullable(),
      minHoldingSeconds: z.number().int().positive(),
      referralWeeks: z.number().int().positive(),
      notice: z.string(),
    }),
  },
  status: {
    path: '/api/status',
    method: 'get',
    params: emptyParams,
    query: emptyQuery,
    response: z.object({
      chainId: z.number().int().positive(),
      deployment: z.enum(['release', 'drill']),
      addresses: z.record(z.string(), addressSchema),
      paused: z.boolean().nullable(),
      ruleVersion: z.string(),
      lastSuccessfulScheduleAt: z.iso.datetime().nullable(),
      lastSuccessfulIndexAt: z.iso.datetime().nullable(),
      indexedBlock: uintString.nullable(),
      headBlock: uintString.nullable(),
      indexedBlockTimestamp: uintString.nullable(),
      indexLagSeconds: z.number().int().nonnegative().nullable(),
      expectedMaxLagSeconds: z
        .number()
        .int()
        .positive()
        .describe('正常调度间隔加公共缓存时间，调度或索引故障时可能超过'),
      staleAfterSeconds: z.number().int().positive(),
      stale: z.boolean(),
    }),
  },
} as const satisfies Record<string, Endpoint>;

export type ReadQuery<Name extends keyof typeof readEndpoints> = z.output<
  (typeof readEndpoints)[Name]['query']
>;
export type ReadResponse<Name extends keyof typeof readEndpoints> = z.output<
  (typeof readEndpoints)[Name]['response']
>;
