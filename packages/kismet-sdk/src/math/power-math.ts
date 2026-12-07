// SPDX-License-Identifier: GPL-3.0-or-later

import {
  fromCollateral,
  isSmallerApprox,
  mulDivDown,
  mulDivUp,
  toCollateral,
  uint256,
  WAD,
} from './fixed-point.js';
import { pow } from './log-exp-math.js';
import {
  redeemTaxRate,
  type RedeemFactors,
  type RedeemTiming,
} from './redeem-math.js';

export interface PowerCurveParams extends RedeemFactors {
  c1: bigint;
  c2: bigint;
  start: bigint;
  tick: bigint;
}

export interface PowerMarketState {
  /** 成交结果的当前供应量，18 位。 */
  supply: bigint;
  /** 协议费率，18 位。 */
  feeRate: bigint;
  /** 抵押品精度，默认为 ERC-20 USDC 的 6 位。 */
  collateralDecimals?: number;
}

export interface PowerRedeemState extends PowerMarketState, RedeemTiming {}

export interface PowerBuyQuote {
  collateralFromUser: bigint;
  collateralToTreasury: bigint;
}

export interface PowerSellQuote {
  collateralToUser: bigint;
  collateralToTreasury: bigint;
}

export interface PowerMintGuess {
  otDeltaGuessOffchain: bigint;
  maxIterations: bigint;
  eps: bigint;
}

export interface PowerBudgetQuote extends PowerBuyQuote {
  otDelta: bigint;
  integratorFee: bigint;
  totalCollateral: bigint;
}

const BPS_SCALE = 10_000n;
const MAX_INTEGRATOR_FEE_BPS = 1_000n;
const DEFAULT_GUESS: PowerMintGuess = {
  otDeltaGuessOffchain: 0n,
  maxIterations: 50n,
  eps: WAD / 1_000n,
};

/** 按 PowerCurve 构造函数的参数顺序解包部署记录。 */
export function powerCurveParams(
  values: readonly [
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
    bigint,
  ],
): PowerCurveParams {
  const [c1, c2, start, timeKink, timeExponent, growthC1, growthC2, tick] =
    values;
  return { c1, c2, start, timeKink, timeExponent, growthC1, growthC2, tick };
}

function calCost(
  curve: PowerCurveParams,
  supply: bigint,
  roundUp: boolean,
): bigint {
  const numerator = pow(uint256(supply + curve.start), uint256(curve.c1 + WAD));
  const mulDiv = roundUp ? mulDivUp : mulDivDown;
  return mulDiv(numerator, WAD, curve.c2);
}

/** 计算 18 位边际价格，与 PowerCurve.simMarginalPrice(supply) 同单位。 */
export function calMarginalPrice(
  curve: PowerCurveParams,
  supply: bigint,
): bigint {
  const xPowC1 = pow(uint256(uint256(supply) + curve.start), curve.c1);
  return mulDivDown(uint256(curve.c1 + WAD), xPowC1, curve.c2);
}

function checkTick(delta: bigint, tick: bigint): void {
  if (tick <= 0n || delta % tick !== 0n)
    throw new RangeError('OT 数量必须对齐曲线 tick');
}

function checkDelta(delta: bigint, tick: bigint): void {
  if (delta <= 0n) throw new RangeError('OT 数量必须大于零');
  checkTick(delta, tick);
}

function mintSwap(
  curve: PowerCurveParams,
  state: PowerMarketState,
  delta: bigint,
): PowerBuyQuote {
  const otFrom = uint256(state.supply);
  const otTo = uint256(otFrom + delta);
  const collateralFrom = calCost(curve, otFrom, false);
  const collateralTo = calCost(curve, otTo, true);
  const collateralCost =
    collateralTo > collateralFrom ? collateralTo - collateralFrom : 1n;
  const collateralToTreasury = mulDivUp(collateralCost, state.feeRate, WAD);
  return {
    collateralFromUser: uint256(collateralCost + collateralToTreasury),
    collateralToTreasury,
  };
}

/** 买入报价包含协议费，实付向上取整，协议费转为抵押品单位时向下取整。 */
export function calMintCostByOtDelta(
  curve: PowerCurveParams,
  state: PowerMarketState,
  delta: bigint,
): PowerBuyQuote {
  checkDelta(delta, curve.tick);
  const { collateralFromUser, collateralToTreasury } = mintSwap(
    curve,
    state,
    delta,
  );
  return {
    collateralFromUser: toCollateral(
      collateralFromUser,
      state.collateralDecimals,
      'up',
    ),
    collateralToTreasury: toCollateral(
      collateralToTreasury,
      state.collateralDecimals,
    ),
  };
}

/** 计算 18 位赎回税率，链上以偏移后的供应量和数量计算。 */
export function calRedeemTaxRate(
  curve: PowerCurveParams,
  state: PowerRedeemState,
  delta: bigint,
): bigint {
  return redeemTaxRate(
    curve,
    state,
    uint256(uint256(state.supply) + curve.start),
    uint256(uint256(delta) + curve.start),
  );
}

/** 卖出报价已扣赎回税及协议费，到账额和协议费均按抵押品最小单位向下取整。 */
export function calRedeemValueByOtDelta(
  curve: PowerCurveParams,
  state: PowerRedeemState,
  delta: bigint,
): PowerSellQuote {
  checkDelta(delta, curve.tick);
  const otFrom = uint256(state.supply);
  const otTo = uint256(otFrom - delta);
  const collateralFrom = calCost(curve, otFrom, false);
  const collateralTo = calCost(curve, otTo, true);
  const collateralTotal =
    collateralFrom > collateralTo ? collateralFrom - collateralTo : 0n;
  const taxRate = calRedeemTaxRate(curve, state, delta);
  const collateralFromPool = mulDivDown(collateralTotal, WAD - taxRate, WAD);
  // 曲线内部先上取整协议费，最后两项各自在抵押品精度向下取整。
  const collateralToTreasury = mulDivUp(collateralFromPool, state.feeRate, WAD);
  const collateralToUser = uint256(collateralFromPool - collateralToTreasury);
  return {
    collateralToUser: toCollateral(collateralToUser, state.collateralDecimals),
    collateralToTreasury: toCollateral(
      collateralToTreasury,
      state.collateralDecimals,
    ),
  };
}

function nonzeroPrice(curve: PowerCurveParams, supply: bigint): bigint {
  const price = calMarginalPrice(curve, supply);
  return price === 0n ? 1n : price;
}

function stepFromDiff(
  collateralDiff: bigint,
  price: bigint,
  tick: bigint,
): bigint {
  const delta = mulDivUp(collateralDiff, WAD, price);
  const tickStep = uint256(delta + tick - 1n) / tick;
  return tickStep === 0n ? 1n : tickStep;
}

function guessMintOtDelta(
  curve: PowerCurveParams,
  state: PowerMarketState,
  target: bigint,
  guess: PowerMintGuess,
): bigint {
  const { tick } = curve;
  const { otDeltaGuessOffchain, maxIterations, eps } = guess;
  let min = 0n;
  let max = 0n;
  let current =
    otDeltaGuessOffchain !== 0n
      ? otDeltaGuessOffchain / tick
      : mulDivDown(target, WAD, nonzeroPrice(curve, state.supply)) / tick;
  if (current === 0n) current = 1n;

  // 与 PowerMint.guessOtDelta 一致，先用离散牛顿迭代寻找搜索区间。
  let iteration = 0n;
  for (; iteration < maxIterations; iteration++) {
    const delta = uint256(current * tick);
    const { collateralFromUser } = mintSwap(curve, state, delta);
    if (isSmallerApprox(collateralFromUser, target, eps)) return delta;

    const price = nonzeroPrice(curve, state.supply + delta);
    if (collateralFromUser > target) {
      max = current;
      if (current === 1n)
        throw new RangeError('抵押品目标无法在指定容差内成交');
      if (min > 0n) break;
      const step = stepFromDiff(collateralFromUser - target, price, tick);
      current = current > step ? current - step : 1n;
    } else {
      min = current;
      if (max > 0n) break;
      current = uint256(
        current + stepFromDiff(target - collateralFromUser, price, tick),
      );
    }
  }
  if (iteration === maxIterations)
    throw new RangeError('买入报价超过最大插值次数');

  // 在 tick 区间内二分，命中同一个向下容差区间即返回。
  for (iteration = 0n; iteration < maxIterations; iteration++) {
    const mid = uint256(min + max + 1n) / 2n;
    const delta = uint256(mid * tick);
    const { collateralFromUser } = mintSwap(curve, state, delta);
    if (isSmallerApprox(collateralFromUser, target, eps)) return delta;
    if (collateralFromUser <= target) {
      if (mid === min) break;
      min = mid;
    } else {
      if (mid === max) break;
      max = mid;
    }
  }
  if (iteration === maxIterations)
    throw new RangeError('买入报价超过最大插值次数');
  throw new RangeError('抵押品目标无法在指定容差内成交');
}

/** 用 PowerCurve 的链上求解器口径，在给定的曲线预算及容差内求 OT。 */
export function calOtDeltaByMintCost(
  curve: PowerCurveParams,
  state: PowerMarketState,
  collateralBudget: bigint,
  guess: PowerMintGuess = DEFAULT_GUESS,
): PowerBuyQuote & { otDelta: bigint } {
  checkTick(uint256(guess.otDeltaGuessOffchain), curve.tick);
  if (guess.maxIterations <= 0n || guess.eps < 0n || guess.eps > WAD)
    throw new RangeError('买入报价猜测参数无效');
  const target = fromCollateral(collateralBudget, state.collateralDecimals);
  const otDelta = guessMintOtDelta(curve, state, target, guess);
  return { ...calMintCostByOtDelta(curve, state, otDelta), otDelta };
}

/** 与 KismetRouter.buyWithCollateral 一致，先扣预算的集成费，再按曲线求 OT。 */
export function quoteBuyWithCollateral(
  curve: PowerCurveParams,
  state: PowerMarketState,
  budget: bigint,
  integratorFeeBps: bigint,
  guess?: PowerMintGuess,
): PowerBudgetQuote {
  if (
    budget <= 0n ||
    integratorFeeBps < 0n ||
    integratorFeeBps > MAX_INTEGRATOR_FEE_BPS
  ) {
    throw new RangeError('买入预算或集成费率无效');
  }
  const budgetAfterFee =
    uint256(budget) - mulDivDown(budget, integratorFeeBps, BPS_SCALE);
  const quote = calOtDeltaByMintCost(curve, state, budgetAfterFee, guess);
  const integratorFee = mulDivDown(
    quote.collateralFromUser,
    integratorFeeBps,
    BPS_SCALE,
  );
  return {
    ...quote,
    integratorFee,
    totalCollateral: uint256(quote.collateralFromUser + integratorFee),
  };
}
