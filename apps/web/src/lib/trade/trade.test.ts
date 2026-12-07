import {
  getDeployment,
  powerCurveAbi,
  powerCurveParams,
  quoteBuyWithCollateral,
  calRedeemValueByOtDelta,
} from 'kismet-sdk';
import { encodeErrorResult, parseEther } from 'viem';
import { describe, expect, it, vi } from 'vitest';
import { formatPrice, formatTickOt } from '../format';
import { createWalletConfig } from '../wallet-config';
import { createTradeExecutor } from './executor';
import { TradeFailure, tradeError } from './errors';
import { createWalletNonceGuard } from './wallet-nonce';
import {
  getQuote,
  minimumBuyBudget,
  roundToTick,
  tradeLimitIssue,
  slippageMinimum,
  type QuoteCurve,
} from './quote';

const deployment = getDeployment('drill');
const market = deployment.addresses.curve;
const tokenId = 1n;
const tick = parseEther('0.01');
const curve = powerCurveParams(deployment.config.curveParams);
const state = {
  supply: parseEther('10000'),
  feeRate: deployment.config.protocolFeeRate,
  collateralDecimals: 6,
  timestampStart: 1n,
  timestampEnd: 10001n,
  timestampCurrent: 5001n,
};
const budget = 10_000_000n;
const feeBps = 100n;
const buy = quoteBuyWithCollateral(curve, state, budget, feeBps);
const mint = vi.fn(async () => [buy.otDelta, buy.collateralFromUser] as const);
const reader: QuoteCurve = {
  mintByBudget: mint,
  mint: async () => [buy.collateralFromUser, buy.collateralToTreasury],
  redeem: async (quantity) => {
    const quote = calRedeemValueByOtDelta(curve, state, quantity);
    return [quote.collateralToUser, quote.collateralToTreasury];
  },
  marginal: async () => 500_000_000_000_000n,
};
const limits = {
  minBuy: 1_000_000n,
  maxBuy: 500_000_000n,
  maxPerMarket: 2_000_000_000n,
};

describe('外部钱包交易', () => {
  it('买入先扣预算集成费，再按曲线和 Router 计算费用及实付', async () => {
    const quote = await getQuote(reader, {
      side: 'buy',
      amount: budget,
      tick,
      feeBps,
    });
    expect(mint).toHaveBeenCalledWith(9_900_000n);
    expect(quote).toMatchObject({
      ot: buy.otDelta,
      collateral: buy.totalCollateral,
      protocolFee: buy.collateralToTreasury,
      integratorFee: buy.integratorFee,
    });
    expect(quote.ot % tick).toBe(0n);
  });

  it('全部卖出向下取整到 tick，并计算税后、费后净回款', async () => {
    const quantity = parseEther('3.005');
    const expected = calRedeemValueByOtDelta(curve, state, parseEther('3'));
    const quote = await getQuote(reader, {
      side: 'sell',
      amount: quantity,
      tick,
      feeBps,
    });
    expect(roundToTick(quantity, tick)).toBe(parseEther('3'));
    expect(formatTickOt(quote.ot, tick, 'zh')).toBe('3.00');
    expect(quote).toMatchObject({
      ot: parseEther('3'),
      collateral: expected.collateralToUser - expected.collateralToUser / 100n,
      protocolFee: expected.collateralToTreasury,
    });
  });

  it('用最终实付校验各限额并向上计算最低预算和滑点保护', () => {
    expect(tradeLimitIssue(999_900n, limits, 0n)).toBe('belowMinimum');
    expect(tradeLimitIssue(500_000_001n, limits, 0n)).toBe('aboveMaximum');
    expect(tradeLimitIssue(10_000_000n, limits, 1_995_000_000n)).toBe(
      'marketLimit',
    );
    expect(tradeLimitIssue(5_000_000n, limits, 1_995_000_000n)).toBeUndefined();
    const suggestedBudget = minimumBuyBudget(1_000_000n, 100n);
    expect(suggestedBudget).toBe(1_001_104n);
    expect(
      quoteBuyWithCollateral(curve, state, suggestedBudget, feeBps)
        .totalCollateral,
    ).toBeGreaterThanOrEqual(limits.minBuy);
    expect(slippageMinimum(101n, 100n)).toBe(100n);
  });

  it('映射嵌套合约错误和钱包拒绝', () => {
    expect(
      tradeError({ cause: { data: '0x88aacae3', message: 'RouterSlippage' } }),
    ).toBe('slippage');
    expect(tradeError({ cause: { code: 4001 } })).toBe('rejected');
    expect(
      tradeError({
        data: encodeErrorResult({
          abi: powerCurveAbi,
          errorName: 'GuessTargetUnreachable',
          args: [2n, 1n],
        }),
      }),
    ).toBe('belowTick');
  });

  it('未触发时无签名，重复业务只发送一次并等待链上确认', async () => {
    const hash = '0x1234';
    const send = vi.fn().mockResolvedValue(hash);
    const wait = vi
      .fn()
      .mockResolvedValue({ transactionHash: hash, blockNumber: 42n });
    const notify = vi.fn();
    const executor = createTradeExecutor(send, wait);
    expect(send).not.toHaveBeenCalled();
    const request = {
      key: 'trade-1',
      account: market,
      router: market,
      market,
      tokenId,
      amount: budget,
      minimum: 1n,
    };
    const first = executor.buy(request, notify);
    const duplicate = executor.buy(request, notify);
    await expect(first).resolves.toMatchObject({ blockNumber: 42n });
    await expect(duplicate).resolves.toMatchObject({ blockNumber: 42n });
    expect(send).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.map(([stage]) => stage.phase)).toEqual([
      'awaitingTrade',
      'confirmingTrade',
      'success',
    ]);
  });

  it('缺少 WalletConnect 项目 ID 时只启用浏览器注入', () => {
    const config = createWalletConfig('   ');
    expect(config.connectors).toHaveLength(1);
    expect(config.connectors[0]?.type).toBe('injected');
    expect(config.chains[0]).toMatchObject({
      id: 5042002,
      nativeCurrency: { symbol: 'USDC', decimals: 18 },
    });
  });

  it('边际价格保留四位有效数字', () => {
    expect(formatPrice('355512345678901', 'zh')).toBe('0.0003555');
  });
});

it.each([{ code: -32601 }, { code: -32005 }, { status: 429 }, { message: 'Failed to fetch' }])(
  '识别钱包的瞬时 RPC 错误 %j',
  (cause) => expect(tradeError({ cause })).toBe('network'),
);

it('钱包瞬时失败后只允许以原 nonce 重试相同请求', async () => {
  const pending = vi.fn().mockResolvedValue(7);
  const send = vi.fn().mockRejectedValueOnce({ code: -32601 })
    .mockResolvedValueOnce('0x1234');
  const run = createWalletNonceGuard(pending);
  const tx = { to: market, data: '0x1234' } as const;
  await expect(run(market, tx, send)).rejects.toThrow('network');
  await expect(run(market, { ...tx, data: '0x5678' }, send)).rejects.toThrow('sendUnknown');
  await expect(run(market, tx, send)).resolves.toBe('0x1234');
  expect(send.mock.calls).toEqual([[7], [7]]);
});

it('待处理 nonce 前进后清除记录并仅提示一次，下一次提交使用新 nonce', async () => {
  const pending = vi.fn().mockResolvedValueOnce(7).mockResolvedValue(8);
  const send = vi.fn().mockRejectedValueOnce({ code: -32005 })
    .mockResolvedValue('0x1234');
  const run = createWalletNonceGuard(pending);
  const tx = { to: market, data: '0x1234' } as const;
  await expect(run(market, tx, send)).rejects.toThrow('network');
  await expect(run(market, tx, send)).rejects.toThrow('previousNonceConsumed');
  expect(send).toHaveBeenCalledOnce();
  await expect(run(market, tx, send)).resolves.toBe('0x1234');
  expect(send.mock.calls).toEqual([[7], [8]]);
});

it('不同内容必须显式放弃不确定记录，旧确认不能清除新记录', async () => {
  const send = vi.fn().mockRejectedValueOnce({ code: -32005 })
    .mockRejectedValueOnce({ code: -32005 }).mockResolvedValue('0x1234');
  const run = createWalletNonceGuard(async () => 7);
  const tx = { to: market, data: '0x1234' } as const;
  const changed = { ...tx, data: '0x5678' } as const;
  await expect(run(market, tx, send)).rejects.toThrow('network');
  const conflict = await run(market, changed, send).catch((error) => error);
  expect(conflict).toMatchObject({ issue: 'sendUnknown', abandon: expect.any(Function) });
  expect(send).toHaveBeenCalledOnce();
  expect(conflict.abandon()).toBe(true);
  await expect(run(market, changed, send)).rejects.toThrow('network');
  expect(conflict.abandon()).toBe(false);
  await expect(run(market, tx, send)).rejects.toThrow('sendUnknown');
  await expect(run(market, changed, send)).resolves.toBe('0x1234');
  expect(send.mock.calls).toEqual([[7], [7], [7]]);
});

it('已广播后读回执遭遇瞬时错误只恢复确认', async () => {
  const hash = '0x1234';
  const send = vi.fn().mockResolvedValue(hash);
  const wait = vi.fn().mockRejectedValueOnce({ code: -32601 })
    .mockResolvedValueOnce({ transactionHash: hash, blockNumber: 51n });
  const executor = createTradeExecutor(send, wait);
  const notify = vi.fn();
  const request = { key: 'retry-confirmation', account: market, router: market, market, tokenId, amount: budget, minimum: 1n };
  await expect(executor.buy(request, notify)).rejects.toThrow('receiptPending');
  await expect(executor.resume(market, notify)).resolves.toMatchObject({ blockNumber: 51n });
  expect(send).toHaveBeenCalledOnce();
});

it('拿到哈希后只恢复回执轮询', async () => {
  const hash = '0x1234';
  const send = vi.fn().mockResolvedValue(hash);
  const wait = vi
    .fn()
    .mockRejectedValueOnce(new TradeFailure('receiptPending'))
    .mockResolvedValueOnce({ transactionHash: hash, blockNumber: 50n });
  const executor = createTradeExecutor(send, wait);
  const notify = vi.fn();
  const request = {
    key: 'trade-2',
    account: market,
    router: market,
    market,
    tokenId,
    amount: budget,
    minimum: 1n,
  };
  await expect(executor.buy(request, notify)).rejects.toThrow('receiptPending');
  expect(executor.pendingConfirmation(market)?.hash).toBe(hash);
  await expect(
    executor.buy({ ...request, key: 'trade-3' }, notify),
  ).rejects.toThrow('receiptPending');
  await expect(executor.resume(market, notify)).resolves.toMatchObject({
    blockNumber: 50n,
  });
  expect(send).toHaveBeenCalledTimes(1);
  expect(wait).toHaveBeenCalledTimes(2);
  expect(executor.pendingConfirmation(market)).toBeUndefined();
});
