// 与 KismetAdaptor.TIMEOUT_PERIOD 一致。
export const MARKET_TIMEOUT_SECONDS = 7n * 24n * 60n * 60n;

export function toUnixSeconds(date: Date): bigint {
  const timestamp = date.getTime();
  if (!Number.isFinite(timestamp)) throw new RangeError('无效日期');
  return BigInt(Math.floor(timestamp / 1000));
}

export function fromUnixSeconds(seconds: bigint): Date {
  const date = new Date(Number(seconds * 1000n));
  if (!Number.isFinite(date.getTime()))
    throw new RangeError('时间戳超出日期范围');
  return date;
}
