// SPDX-License-Identifier: GPL-3.0-or-later

import { clamp, mulDivUp, WAD } from './fixed-point.js';
import { exp, pow } from './log-exp-math.js';

export interface RedeemTiming {
  timestampStart: bigint;
  timestampEnd: bigint;
  timestampCurrent: bigint;
}

export interface RedeemFactors {
  timeKink: bigint;
  timeExponent: bigint;
  growthC1: bigint;
  growthC2: bigint;
}

interface RedeemParams extends RedeemFactors {
  timeFromStartToEnd: bigint;
  timeFromStartToRedeem: bigint;
}

const MINIMUM_TAX_RATE = WAD / 1_000n;
const MAXIMUM_TAX_RATE = (WAD * 9n) / 10n;
const MINIMUM_OT_PROPORTION = WAD / 100_000_000n;

function newRedeemParams(
  params: RedeemFactors,
  timing: RedeemTiming,
): RedeemParams {
  const { timestampStart, timestampEnd, timestampCurrent } = timing;
  if (timestampEnd <= timestampStart) {
    return { ...params, timeFromStartToEnd: 1n, timeFromStartToRedeem: 1n };
  }
  const timeFromStartToEnd = timestampEnd - timestampStart;
  const timeFromStartToRedeem = clamp(
    timestampCurrent - timestampStart,
    0n,
    timeFromStartToEnd,
  );
  return { ...params, timeFromStartToEnd, timeFromStartToRedeem };
}

function calGrowthFactor(
  params: RedeemParams,
  supply: bigint,
  delta: bigint,
): bigint {
  let otProportion = mulDivUp(delta, WAD, supply);
  if (otProportion < MINIMUM_OT_PROPORTION)
    otProportion = MINIMUM_OT_PROPORTION;
  const exponent = mulDivUp(params.growthC2, otProportion, WAD);
  return mulDivUp(params.growthC1, exp(exponent), WAD);
}

function calSupplyFactor(supply: bigint): bigint {
  if (supply <= 1_000_000n * WAD) return WAD;
  if (supply <= 10_000_000n * WAD) return (WAD * 125n) / 100n;
  return (WAD * 15n) / 10n;
}

function calTimeFactor(params: RedeemParams): bigint {
  const timePassed = mulDivUp(
    params.timeFromStartToRedeem,
    WAD,
    params.timeFromStartToEnd,
  );
  let base = WAD;
  if (timePassed > params.timeKink) base += timePassed - params.timeKink;
  return pow(base, params.timeExponent);
}

export function redeemTaxRate(
  factors: RedeemFactors,
  timing: RedeemTiming,
  supply: bigint,
  delta: bigint,
): bigint {
  const params = newRedeemParams(factors, timing);
  const growthFactor = calGrowthFactor(params, supply, delta);
  const supplyFactor = calSupplyFactor(supply);
  const timeFactor = calTimeFactor(params);
  const rate = mulDivUp(
    mulDivUp(growthFactor, supplyFactor, WAD),
    timeFactor,
    WAD,
  );
  return clamp(rate, MINIMUM_TAX_RATE, MAXIMUM_TAX_RATE);
}
