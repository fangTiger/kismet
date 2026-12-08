import { OT_DECIMALS, parseOt, parseUsdc, roundDownToTick } from 'kismet-sdk';
import { maxUint256, parseUnits } from 'viem';
import { TradeFailure } from './errors';

const bpsScale = 10_000n;
const otScale = 10n ** BigInt(OT_DECIMALS);
const usdcToWad = 10n ** 12n;

export const roundToTick = roundDownToTick;

export type TradeSide = 'buy' | 'sell';

export interface QuoteCurve {
  mintByBudget(budget: bigint): Promise<readonly [bigint, bigint]>;
  mint(quantity: bigint): Promise<readonly [bigint, bigint]>;
  redeem(quantity: bigint): Promise<readonly [bigint, bigint]>;
  marginal(): Promise<bigint>;
}

export interface Quote {
  supply?: bigint;
  ot: bigint;
  collateral: bigint;
  averagePrice: bigint;
  priceImpactBps: bigint | null;
  protocolFee: bigint;
  integratorFee: bigint;
}

export interface QuoteInput {
  side: TradeSide;
  amount: bigint;
  tick: bigint;
  feeBps: bigint;
}

export async function getQuote(
  curve: QuoteCurve,
  { side, amount, tick, feeBps }: QuoteInput,
): Promise<Quote> {
  const buy = side === 'buy';
  const integratorFeeFor = (amount: bigint) => (amount * feeBps) / bpsScale;
  const ot = buy
    ? (await curve.mintByBudget(amount - integratorFeeFor(amount)))[0]
    : roundToTick(amount, tick);
  if (ot === 0n) throw new TradeFailure('belowTick');
  const [[curveCollateral, protocolFee], marginal] = await Promise.all([
    buy ? curve.mint(ot) : curve.redeem(ot),
    curve.marginal(),
  ]);
  const integratorFee = integratorFeeFor(curveCollateral);
  const collateral = buy
    ? curveCollateral + integratorFee
    : curveCollateral - integratorFee;
  if (collateral === 0n) throw new TradeFailure('belowTick');
  if (buy && collateral > amount) throw new TradeFailure('slippage');
  const averagePrice = (collateral * usdcToWad * otScale) / ot;
  const priceImpactBps =
    marginal === 0n
      ? null
      : ((buy ? averagePrice - marginal : marginal - averagePrice) * bpsScale) /
        marginal;
  return {
    ot,
    collateral,
    averagePrice,
    priceImpactBps,
    protocolFee,
    integratorFee,
  };
}

export interface TradeLimits {
  minBuy: bigint;
  maxBuy: bigint;
  maxPerMarket: bigint;
}

export function remainingBuyLimit({ maxPerMarket }: TradeLimits, paid: bigint) {
  return paid >= maxPerMarket ? 0n : maxPerMarket - paid;
}

export function tradeLimitIssue(
  paid: bigint,
  limits: TradeLimits,
  cumulative: bigint,
) {
  if (paid < limits.minBuy) return 'belowMinimum';
  if (paid > limits.maxBuy) return 'aboveMaximum';
  if (paid > remainingBuyLimit(limits, cumulative)) return 'marketLimit';
}

export function minimumBuyBudget(minimumPaid: bigint, feeBps: bigint) {
  // 反解 Router 的两次集成费取整，并预留 Decoder 默认的 0.1% 曲线求解容差。
  const minimumCurveCost =
    (minimumPaid * bpsScale + bpsScale + feeBps - 1n) / (bpsScale + feeBps);
  const target = (minimumCurveCost * 1_000n + 998n) / 999n;
  const divisor = bpsScale - feeBps;
  return (target * bpsScale + divisor - 1n) / divisor;
}

export function slippageMinimum(amount: bigint, slippageBps: bigint) {
  return (amount * (bpsScale - slippageBps) + bpsScale - 1n) / bpsScale;
}

export function parseSlippage(value: string) {
  if (!/^\d{1,3}(?:\.\d{0,2})?$/.test(value)) return;
  const bps = parseUnits(value, 2);
  if (bps < bpsScale) return bps;
}

export function parseTradeAmount(side: TradeSide, input: string) {
  if (input.length > 80) return;
  try {
    const amount = (side === 'buy' ? parseUsdc : parseOt)(input.trim());
    if (amount > 0n && amount <= maxUint256) return amount;
  } catch {
    // 保留原输入供用户修改。
  }
}
