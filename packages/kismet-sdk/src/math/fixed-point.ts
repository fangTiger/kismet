// SPDX-License-Identifier: GPL-3.0-or-later

export const WAD = 10n ** 18n;
const MAX_UINT256 = (1n << 256n) - 1n;

export function uint256(value: bigint): bigint {
  if (value < 0n || value > MAX_UINT256)
    throw new RangeError('数值超出 uint256 范围');
  return value;
}

// bigint 保留 Solidity fullMulDiv 的宽乘积，最后检查商的 uint256 范围。
export function mulDivDown(a: bigint, b: bigint, denominator: bigint): bigint {
  return uint256((uint256(a) * uint256(b)) / uint256(denominator));
}

export function mulDivUp(a: bigint, b: bigint, denominator: bigint): bigint {
  const product = uint256(a) * uint256(b);
  const quotient = product / uint256(denominator);
  return uint256(quotient + (product % denominator === 0n ? 0n : 1n));
}

export function clamp(value: bigint, lower: bigint, upper: bigint): bigint {
  if (value < lower) return lower;
  if (value > upper) return upper;
  return value;
}

export function isSmallerApprox(
  value: bigint,
  target: bigint,
  eps: bigint,
): boolean {
  return value <= target && value >= mulDivUp(target, WAD - eps, WAD);
}

function collateralScale(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 77) {
    throw new RangeError('抵押品精度超出 uint256 范围');
  }
  return 10n ** BigInt(decimals);
}

/** 将合约内部 18 位金额转为抵押品最小单位，默认 6 位且向下取整。 */
export function toCollateral(
  value: bigint,
  decimals = 6,
  rounding: 'up' | 'down' = 'down',
): bigint {
  const mulDiv = rounding === 'up' ? mulDivUp : mulDivDown;
  return mulDiv(value, collateralScale(decimals), WAD);
}

/** 将抵押品最小单位转为合约内部 18 位金额。 */
export function fromCollateral(value: bigint, decimals = 6): bigint {
  return mulDivDown(value, WAD, collateralScale(decimals));
}
