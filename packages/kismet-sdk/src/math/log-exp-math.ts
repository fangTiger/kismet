// SPDX-License-Identifier: MIT
// 移植自 contracts/src/ft/libraries/LogExpMath.sol。
// 原作者 Fernando Martinelli、Sergio Yuhjtman、Daniel Fernandez。
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation
// the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
// permit persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO
// THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
// TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { WAD } from './fixed-point.js';

const ONE_20 = 10n ** 20n;
const ONE_36 = 10n ** 36n;
const MAX_EXP = 130n * WAD;
const MIN_EXP = -41n * WAD;
const MILD_EXPONENT_BOUND = (1n << 254n) / ONE_20;
const LN_36_LOWER_BOUND = WAD - WAD / 10n;
const LN_36_UPPER_BOUND = WAD + WAD / 10n;

// 前两项的指数因子采用整数，其余采用 20 位定点数，顺序与 Solidity 常量一致。
const INTEGER_FACTORS = [
  [
    128_000_000_000_000_000_000n,
    38_877_084_059_945_950_922_200_000_000_000_000_000_000_000_000_000_000_000n,
  ],
  [64_000_000_000_000_000_000n, 6_235_149_080_811_616_882_910_000_000n],
] as const;

const FIXED_FACTORS = [
  [
    3_200_000_000_000_000_000_000n,
    7_896_296_018_268_069_516_100_000_000_000_000n,
  ],
  [1_600_000_000_000_000_000_000n, 888_611_052_050_787_263_676_000_000n],
  [800_000_000_000_000_000_000n, 298_095_798_704_172_827_474_000n],
  [400_000_000_000_000_000_000n, 5_459_815_003_314_423_907_810n],
  [200_000_000_000_000_000_000n, 738_905_609_893_065_022_723n],
  [100_000_000_000_000_000_000n, 271_828_182_845_904_523_536n],
  [50_000_000_000_000_000_000n, 164_872_127_070_012_814_685n],
  [25_000_000_000_000_000_000n, 128_402_541_668_774_148_407n],
  [12_500_000_000_000_000_000n, 113_314_845_306_682_631_683n],
  [6_250_000_000_000_000_000n, 106_449_445_891_785_942_956n],
] as const;

export function pow(x: bigint, y: bigint): bigint {
  if (y === 0n) return WAD;
  if (x === 0n) return 0n;
  if (x < 0n || x >> 255n !== 0n) throw new RangeError('幂运算底数超出范围');
  if (y < 0n || y >= MILD_EXPONENT_BOUND)
    throw new RangeError('幂运算指数超出范围');

  let logTimesY: bigint;
  if (LN_36_LOWER_BOUND < x && x < LN_36_UPPER_BOUND) {
    // 两次乘法保留 36 位对数的低位，bigint 有符号除法与 EVM 同样向零截断。
    const log36 = lnSeries(x * WAD, ONE_36, 15n);
    logTimesY = (log36 / WAD) * y + ((log36 % WAD) * y) / WAD;
  } else {
    logTimesY = ln20(x) * y;
  }
  logTimesY /= WAD;
  if (logTimesY < MIN_EXP || logTimesY > MAX_EXP)
    throw new RangeError('幂运算对数乘积超出范围');
  return exp(logTimesY);
}

export function exp(exponent: bigint): bigint {
  if (exponent < MIN_EXP || exponent > MAX_EXP)
    throw new RangeError('自然指数超出范围');
  if (exponent < 0n) return (WAD * WAD) / exp(-exponent);

  let remainder = exponent;
  let integerFactor = 1n;
  for (const [power, factor] of INTEGER_FACTORS) {
    if (remainder >= power) {
      remainder -= power;
      integerFactor = factor;
      break;
    }
  }

  remainder *= 100n;
  let product = ONE_20;
  // 余项足够小，指数计算只使用 x2 至 x9。
  for (const [power, factor] of FIXED_FACTORS.slice(0, 8)) {
    if (remainder >= power) {
      remainder -= power;
      product = (product * factor) / ONE_20;
    }
  }

  let term = remainder;
  let seriesSum = ONE_20 + term;
  for (let order = 2n; order <= 12n; order++) {
    term = (term * remainder) / ONE_20 / order;
    seriesSum += term;
  }
  return (((product * seriesSum) / ONE_20) * integerFactor) / 100n;
}

// 对应 Solidity _ln，保留从 18 位切换到 20 位的时机与每次截断。
function ln20(value: bigint): bigint {
  if (value < WAD) return -ln20((WAD * WAD) / value);

  let remainder = value;
  let sum = 0n;
  for (const [power, factor] of INTEGER_FACTORS) {
    if (remainder >= factor * WAD) {
      remainder /= factor;
      sum += power;
    }
  }

  sum *= 100n;
  remainder *= 100n;
  for (const [power, factor] of FIXED_FACTORS) {
    if (remainder >= factor) {
      remainder = (remainder * ONE_20) / factor;
      sum += power;
    }
  }
  return (sum + lnSeries(remainder, ONE_20, 11n)) / 100n;
}

// 对应 _ln 与 _ln_36 的余项展开，各自截断到第六项和第八项。
function lnSeries(value: bigint, scale: bigint, lastDivisor: bigint): bigint {
  const z = ((value - scale) * scale) / (value + scale);
  const zSquared = (z * z) / scale;
  let numerator = z;
  let sum = z;
  for (let divisor = 3n; divisor <= lastDivisor; divisor += 2n) {
    numerator = (numerator * zSquared) / scale;
    sum += numerator / divisor;
  }
  return sum * 2n;
}
