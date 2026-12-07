import { impliedProbabilities, isWinner, MARKET_TIMEOUT_SECONDS } from 'kismet-sdk';
import type { ReadQuery, ReadResponse } from 'kismet-api';
import type { Locale } from '../i18n/routing';

export type MarketSummary = ReadResponse<'marketList'>['items'][number];
export type MarketDetails = ReadResponse<'marketDetails'>;
export type Outcome = MarketSummary['outcomes'][number];
export type MarketStatus = MarketSummary['status'];
export type Granularity = ReadQuery<'priceHistory'>['granularity'];
export type HistoryRange = 'hour' | 'day' | 'week' | 'month';

export const initialHistory = { granularity: '1h', range: 'week' } as const;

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

export function marketTitle(market: MarketSummary, locale: Locale) {
  return market.titleTranslations?.[locale]?.trim() || market.title;
}

export function outcomeResult(status: MarketStatus, tokenId: string, answer?: string) {
  if (status === 'timeout') return 'winner';
  if (!answer || !isWinner(BigInt(answer), BigInt(tokenId))) return;
  if (status === 'resolved') return 'provisional';
  if (status === 'finalised') return 'winner';
}

export function marketTimeoutAt(timestampEnd: string) {
  return (BigInt(timestampEnd) + MARKET_TIMEOUT_SECONDS).toString();
}

export const isSettled = (status: MarketStatus) => status === 'finalised' || status === 'timeout';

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
};
const rangeSeconds = { hour: 3600, day: 86400, week: 604800, month: 2592000 };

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
  market: Pick<MarketDetails, 'timestampEnd'>,
  tokenId: string,
  granularity: Granularity,
  range: HistoryRange,
  now: number,
): ReadQuery<'priceHistory'> {
  return {
    tokenId,
    granularity,
    ...priceRange(granularity, range, Math.min(now, Number(market.timestampEnd))),
  };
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
