import { describe, expect, it } from 'vitest';
import {
  calMarginalPrice,
  calMintCostByOtDelta,
  calRedeemTaxRate,
  calRedeemValueByOtDelta,
  fromCollateral,
  quoteBuyWithCollateral,
  toCollateral,
  type PowerCurveParams,
} from '../src/math/index.js';

const ONE = 10n ** 18n;
const curve: PowerCurveParams = {
  c1: 750_000_000_000_000_000n,
  c2: 2_000_000_000_000_000_000_000_000n,
  start: 8_888_888_888_888_888_888n,
  timeKink: ONE / 2n,
  timeExponent: 5n * ONE,
  growthC1: 56_700_000_000_000_000n,
  growthC2: 1_590_000_000_000_000_000n,
  tick: ONE / 100n,
};
const state = { supply: 100n * ONE, feeRate: ONE / 100n };
const redeem = {
  ...state,
  timestampStart: 100n,
  timestampEnd: 200n,
  timestampCurrent: 150n,
};

function quoteAtBudget(budget: bigint) {
  return quoteBuyWithCollateral(curve, state, budget, 100n);
}

describe('PowerCurve 定点数报价', () => {
  it('按供应量求 18 位边际价格，线性曲线的价格为常量', () => {
    const linearCurve = { ...curve, c1: 0n, c2: 4n * ONE };
    expect(calMarginalPrice(linearCurve, 0n)).toBe(ONE / 4n);
    expect(calMarginalPrice(linearCurve, 10_000n * ONE)).toBe(ONE / 4n);
    expect(calMarginalPrice(curve, state.supply)).toBeGreaterThan(
      calMarginalPrice(curve, 0n),
    );
  });

  it('按买入与卖出的方向换算 6 位抵押品，并支持 18 位抵押品', () => {
    const scaled = 2_000_000_000_001n;
    expect(toCollateral(scaled, 6, 'up')).toBe(3n);
    expect(toCollateral(scaled)).toBe(2n);
    expect(fromCollateral(2n)).toBe(2_000_000_000_000n);
    expect(toCollateral(scaled, 18, 'up')).toBe(scaled);
  });

  it('对齐赎回时间拐点和截止时刻', () => {
    const before = { ...redeem, timestampCurrent: 50n };
    const closing = { ...redeem, timestampCurrent: 200n };
    const after = { ...redeem, timestampCurrent: 500n };
    expect(calRedeemTaxRate(curve, before, ONE)).toBe(
      calRedeemTaxRate(curve, redeem, ONE),
    );
    expect(calRedeemTaxRate(curve, after, ONE)).toBe(
      calRedeemTaxRate(curve, closing, ONE),
    );
    expect(calRedeemTaxRate(curve, closing, ONE)).toBeGreaterThan(
      calRedeemTaxRate(curve, redeem, ONE),
    );
    expect(
      calRedeemValueByOtDelta(curve, closing, ONE).collateralToUser,
    ).toBeLessThan(
      calRedeemValueByOtDelta(curve, before, ONE).collateralToUser,
    );
  });

  it('将赎回税率限制为 0.1% 至 90%', () => {
    expect(calRedeemTaxRate({ ...curve, growthC1: 0n }, redeem, ONE)).toBe(
      ONE / 1_000n,
    );
    expect(
      calRedeemTaxRate({ ...curve, growthC1: 10n * ONE }, redeem, ONE),
    ).toBe((9n * ONE) / 10n);
  });

  it('先从预算扣除集成费，再按链上 0.1% 容差求 OT', () => {
    const budget = 1_234_567n;
    const quote = quoteAtBudget(budget);
    const budgetAfterFee = budget - (budget * 100n) / 10_000n;
    expect(quote.otDelta % curve.tick).toBe(0n);
    expect(quote.collateralFromUser).toBeLessThanOrEqual(budgetAfterFee);
    expect(quote.collateralFromUser * 1_000n).toBeGreaterThanOrEqual(
      budgetAfterFee * 999n,
    );
    expect(
      calMintCostByOtDelta(curve, state, quote.otDelta).collateralFromUser,
    ).toBe(quote.collateralFromUser);
    expect(quote.integratorFee).toBe(
      (quote.collateralFromUser * 100n) / 10_000n,
    );
    expect(quote.totalCollateral).toBe(
      quote.collateralFromUser + quote.integratorFee,
    );
    expect(quote.totalCollateral).toBeLessThanOrEqual(budget);
  });

  it('拒绝零 OT、非整 tick、超过供应量的卖出与不足一 tick 的预算', () => {
    expect(() => calMintCostByOtDelta(curve, state, 0n)).toThrow(RangeError);
    expect(() => calMintCostByOtDelta(curve, state, curve.tick + 1n)).toThrow(
      RangeError,
    );
    expect(() =>
      calRedeemValueByOtDelta(curve, redeem, state.supply + curve.tick),
    ).toThrow(RangeError);
    const largeMarket = { ...state, supply: 1_000_000n * ONE };
    expect(
      calMintCostByOtDelta(curve, largeMarket, curve.tick).collateralFromUser,
    ).toBeGreaterThan(1n);
    expect(() => quoteBuyWithCollateral(curve, largeMarket, 1n, 100n)).toThrow(
      RangeError,
    );
  });

  it('拒绝 Solidity 无符号参数无法表示的负数', () => {
    expect(() =>
      calMintCostByOtDelta(curve, { ...state, feeRate: -1n }, curve.tick),
    ).toThrow(RangeError);
    expect(() => calRedeemTaxRate(curve, redeem, -1n)).toThrow(RangeError);
  });
});
