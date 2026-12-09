import type { BlitzDeployment } from 'kismet-sdk';
import { keccak256, stringToHex, type Hash } from 'viem';
import {
  blitzAssets,
  blitzMarkets,
  type BlitzAsset,
  type BlitzSource,
} from './prices';

export type EvidenceSource = {
  asset: BlitzAsset;
  source: BlitzSource;
  candleTime: number;
  close: bigint | null;
  rawKeccak: Hash | null;
};

export type VoidReason =
  'source-deviation' | 'price-out-of-range' | 'missing-candle';
const graceSeconds = 180;

export function buildEvidence(
  { chainId, addresses, config }: BlitzDeployment,
  t: number,
  now: number,
  rows: readonly EvidenceSource[],
) {
  const sources = blitzMarkets.map(({ asset, source }) => {
    const row = rows.find(
      (item) =>
        item.asset === asset &&
        item.source === source &&
        item.candleTime === t - 60,
    );
    // 各层对象的键按字典序构造，JSON.stringify 保留键序。
    return {
      asset,
      candleTime: t - 60,
      close: row?.close?.toString() ?? null,
      rawKeccak: row?.rawKeccak ?? null,
      source,
    };
  });
  const prices: string[] = [];
  let deviation = false;
  let outOfRange = false;
  for (const [index] of blitzAssets.entries()) {
    const a = sources[2 * index].close;
    const b = sources[2 * index + 1].close;
    if (a === null || b === null) continue;
    const [x, y] = [BigInt(a), BigInt(b)];
    const min = x < y ? x : y;
    const max = x > y ? x : y;
    const mean = (min + max) / 2n;
    if (min > 0n && (max - min) * 10_000n > 50n * min) deviation = true;
    if (min <= 0n || mean > config.priceUpperBound) outOfRange = true;
    prices.push(mean.toString());
  }
  const missing = prices.length !== blitzAssets.length;
  if (!deviation && missing && now < t + graceSeconds) return undefined;
  const invalid: VoidReason | undefined = deviation
    ? 'source-deviation'
    : outOfRange
      ? 'price-out-of-range'
      : missing
        ? 'missing-candle'
        : undefined;
  const domain = { chainId, verifyingContract: addresses.blitz.toLowerCase() };
  const fields = {
    sources,
    t,
    verifyingContract: domain.verifyingContract,
    version: 1,
  };
  const payload = invalid
    ? { kind: 'void' as const, voidReason: invalid }
    : { kind: 'snapshot' as const, prices: prices as [string, string, string] };
  const evidence = JSON.stringify(
    invalid
      ? { chainId, kind: payload.kind, ...fields, voidReason: invalid }
      : { chainId, kind: payload.kind, prices, ...fields },
  );
  return {
    ...payload,
    evidence,
    evidenceHash: keccak256(stringToHex(evidence)),
  };
}
