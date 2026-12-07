const MAX_OUTCOMES = 256;
const PROBABILITY_SCALE = 10n ** 18n;

export function toTokenId(index: number): bigint {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_OUTCOMES) {
    throw new RangeError('结果索引必须为 0 至 255 的整数');
  }
  return 1n << BigInt(index);
}

export function isWinner(answer: bigint, tokenId: bigint): boolean {
  return (answer & tokenId) !== 0n;
}

export function getAllOutcomeMask(count: number): bigint {
  if (!Number.isInteger(count) || count < 0 || count > MAX_OUTCOMES) {
    throw new RangeError('结果数量必须为 0 至 256 的整数');
  }
  return (1n << BigInt(count)) - 1n;
}

/** 按价格份额向下取整，默认以 10^18 表示 100%。总价格为零时，各结果均返回零。 */
export function impliedProbabilities(
  prices: readonly bigint[],
  scale: bigint = PROBABILITY_SCALE,
): bigint[] {
  if (scale <= 0n) throw new RangeError('概率精度必须为正数');
  let total = 0n;
  for (const price of prices) {
    if (price < 0n) throw new RangeError('价格必须为非负数');
    total += price;
  }
  return prices.map((price) => (total === 0n ? 0n : (price * scale) / total));
}
