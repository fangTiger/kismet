import {
  impliedProbabilities,
  isWinner,
  MARKET_TIMEOUT_SECONDS,
} from 'kismet-sdk';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import type { Locale } from '../i18n/routing';

export type MarketSummary = ReadResponse<'marketList'>['items'][number];
export type MarketDetails = ReadResponse<'marketDetails'>;
export type Outcome = MarketSummary['outcomes'][number];
export type MarketStatus = MarketSummary['status'];
export type Granularity = ReadQuery<'priceHistory'>['granularity'];
export type HistoryRange =
  'hour' | 'sixHours' | 'day' | 'week' | 'month' | 'all';

export const initialHistory = { granularity: '1d', range: 'all' } as const;

export const marketStatuses = [
  'upcoming',
  'trading',
  'closed',
  'resolved',
  'finalised',
  'timeout',
] as const satisfies MarketStatus[];
export const marketSorts = ['hot', 'closing', 'latest'] as const;
export const initialMarketQuery = { sort: 'hot', limit: '12' } as const;
export const arcscan = 'https://testnet.arcscan.app';

export function marketTitle(
  market: Pick<MarketSummary, 'title' | 'titleTranslations'>,
  locale: Locale,
) {
  return market.titleTranslations?.[locale]?.trim() || market.title;
}

export function outcomeResult(
  status: MarketStatus,
  tokenId: string,
  answer?: string,
) {
  if (status === 'timeout') return 'winner';
  if (!answer || !isWinner(BigInt(answer), BigInt(tokenId))) return;
  if (status === 'resolved') return 'provisional';
  if (status === 'finalised') return 'winner';
}

export function marketTimeoutAt(timestampEnd: string) {
  return (BigInt(timestampEnd) + MARKET_TIMEOUT_SECONDS).toString();
}

export const isSettled = (status: MarketStatus) =>
  status === 'finalised' || status === 'timeout';

export function outcomeName(outcome: Outcome, locale: Locale) {
  return outcome.nameTranslations?.[locale]?.trim() || outcome.name;
}

export function withImpliedProbabilities<T extends { price: string }>(
  outcomes: T[],
) {
  const probabilities = impliedProbabilities(
    outcomes.map(({ price }) => BigInt(price)),
  );
  return outcomes.map((outcome, index) => ({
    ...outcome,
    impliedProbability: probabilities[index]!.toString(),
  }));
}

const granularitySeconds = {
  '1m': 60,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '1d': 86400,
  '1w': 604800,
  '30d': 2592000,
};
const rangeSeconds = {
  hour: 3600,
  sixHours: 21600,
  day: 86400,
  week: 604800,
  month: 2592000,
  all: Number.POSITIVE_INFINITY,
};

export const chartGranularity = {
  hour: '1m',
  sixHours: '1m',
  day: '5m',
  week: '1h',
  month: '1h',
  all: '1d',
} as const;

export function priceRange(
  granularity: Granularity,
  range: HistoryRange,
  now: number,
) {
  // 接口最多接受 500 个 UTC 桶。499 个完整桶为任意时间偏移留出余量。
  const seconds = Math.min(
    granularitySeconds[granularity] * 499,
    rangeSeconds[range],
  );
  return { from: String(Math.max(0, now + 1 - seconds)), to: String(now + 1) };
}

export function marketHistoryQuery(
  market: Pick<MarketDetails, 'timestampEnd'> &
    Partial<Pick<MarketDetails, 'timestampStart'>>,
  tokenId: string,
  granularity: Granularity,
  range: HistoryRange,
  now: number,
): ReadQuery<'priceHistory'> {
  const end = Math.min(now, Number(market.timestampEnd));
  if (range === 'all' && market.timestampStart) {
    const start = Math.min(end, Number(market.timestampStart));
    const span = end - start;
    return {
      tokenId,
      granularity:
        (['1m', '5m', '1h', '1d', '1w', '30d'] as const).find(
          (item) => span < 499 * granularitySeconds[item],
        ) ?? '30d',
      from: String(Math.max(0, start)),
      to: String(end + 1),
      carry: 'true',
    };
  }
  return {
    tokenId,
    granularity,
    ...priceRange(granularity, range, end),
  };
}

export function marketCapSeries(
  history: ReadResponse<'priceHistory'> | undefined,
  outcome: Pick<Outcome, 'marketCap'>,
  status: MarketStatus,
  now: number,
) {
  if (!history) return [];
  const points = history.points.map(({ bucketStart, supply, price }) => ({
    time: Number(bucketStart),
    value: Number(marketCap(BigInt(supply), BigInt(price))) / 1e6,
  }));
  const previous = points.at(-1);
  const end = Number(history.to) - 1;
  if (previous && end > previous.time) points.push({ ...previous, time: end });
  if (status === 'finalised' || status === 'timeout') {
    const value = Number(outcome.marketCap) / 1e6;
    const last = points.at(-1);
    if (!last || now > last.time) points.push({ time: now, value });
    else last.value = value;
  }
  return points;
}

export function externalEvidence(uri: string | null) {
  if (!uri) return;
  try {
    const url = new URL(uri);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.href;
    if (url.protocol === 'ipfs:' && /^[a-z0-9]+$/i.test(url.hostname)) {
      return `https://ipfs.io/ipfs/${url.hostname}${url.pathname}`;
    }
  } catch {
    // 外部依据只展示可导航的链接。
  }
}

const wad = 10n ** 18n;

export function marketCap(supply: bigint, price: bigint) {
  return (supply * price) / 10n ** 30n;
}

export function potentialMultiple(pool: bigint, cap: bigint) {
  return cap > 0n ? Number(pool) / Number(cap) : null;
}

export function priceChange(price: bigint, baseline: bigint) {
  return baseline > 0n
    ? (Number(price - baseline) / Number(baseline)) * 100
    : null;
}

export function estimatedWinningPayout(
  holding: bigint,
  supply: bigint,
  pool: bigint,
  buy: {
    ot: bigint;
    collateral: bigint;
    protocolFee: bigint;
    integratorFee: bigint;
  },
) {
  const nextSupply = supply + buy.ot;
  return nextSupply > 0n
    ? ((holding + buy.ot) *
        (pool + buy.collateral - buy.protocolFee - buy.integratorFee)) /
        nextSupply
    : null;
}

export function marketShare(amount: bigint, total: bigint) {
  return total > 0n ? (amount * wad) / total : 0n;
}
