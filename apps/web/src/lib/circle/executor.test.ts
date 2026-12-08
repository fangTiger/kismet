import { expect, it, vi } from 'vitest';
import { createCircleExecutor } from './executor';
import { TradeFailure } from '../trade/errors';

const address = '0x0000000000000000000000000000000000000031';
const hash = `0x${'32'.repeat(32)}` as const;
const intent = {
  key: 'purchase-1',
  account: address,
  router: address,
  market: address,
  tokenId: 1n,
  amount: 100n,
  minimum: 2n,
} as const;
const id = '12345678-1234-4321-8123-123456789abc';

function fixture() {
  const deps = {
    ensureTerms: vi.fn(async () => {}),
    challenge: vi.fn(async () => ({ challengeId: 'challenge' })),
    execute: vi.fn(async () => ({})),
    lookup: vi.fn(async () => ({ id })),
    transaction: vi.fn(async () => ({
      state: 'COMPLETE' as const,
      txHash: hash,
      errorReason: null,
    })),
    receipt: vi.fn(async () => ({ transactionHash: hash, blockNumber: 22n })),
    pause: vi.fn(async () => {}),
  };
  return { deps, executor: createCircleExecutor(deps), notify: vi.fn() };
}

it('异步确认后读取链上回执，重复点击复用同一笔执行', async () => {
  const { deps, executor, notify } = fixture();
  const first = executor.buy(intent, notify);
  expect(executor.buy(intent, notify)).toBe(first);
  await expect(first).resolves.toMatchObject({ transactionHash: hash });
  expect(deps.execute).toHaveBeenCalledTimes(1);
  expect(deps.lookup).toHaveBeenCalledWith(intent.key);
  expect(deps.transaction).toHaveBeenCalledWith(id);
  expect(notify.mock.calls.map(([stage]) => stage.phase)).toEqual([
    'awaitingTrade',
    'confirmingTrade',
    'confirmingTrade',
    'success',
  ]);
});

it('取消后以原业务键再次打开同一挑战', async () => {
  const { deps, executor, notify } = fixture();
  deps.execute.mockRejectedValueOnce(new TradeFailure('rejected'));
  await expect(executor.buy(intent, notify)).rejects.toMatchObject({
    issue: 'rejected',
  });
  await expect(executor.buy(intent, notify)).resolves.toBeDefined();
  expect(deps.challenge).toHaveBeenCalledTimes(2);
  expect(deps.challenge.mock.calls[0]).toEqual(deps.challenge.mock.calls[1]);
});

it('挑战过期后由同一业务键请求服务端校验并续发', async () => {
  const { deps, executor, notify } = fixture();
  deps.execute.mockRejectedValueOnce(new TradeFailure('challengeExpired'));
  await expect(executor.buy(intent, notify)).rejects.toMatchObject({
    issue: 'challengeExpired',
  });
  await executor.buy(intent, notify);
  expect(deps.challenge).toHaveBeenLastCalledWith(
    expect.objectContaining({
      key: intent.key,
      expiredChallengeId: 'challenge',
    }),
  );
});

it('交易拒绝显示可读错误，保留终态避免重发', async () => {
  const { deps, executor, notify } = fixture();
  deps.transaction.mockResolvedValue({
    state: 'DENIED',
    txHash: null,
    errorReason: null,
  } as never);
  await expect(executor.buy(intent, notify)).rejects.toMatchObject({
    issue: 'circleDenied',
  });
  await expect(executor.buy(intent, notify)).rejects.toMatchObject({
    issue: 'circleDenied',
  });
  expect(deps.execute).toHaveBeenCalledTimes(1);
});

it('无法确认提交时只查询既有交易，再读取链上回执', async () => {
  const { deps, executor, notify } = fixture();
  deps.execute.mockRejectedValueOnce(new TradeFailure('network'));
  await expect(executor.buy(intent, notify)).rejects.toMatchObject({
    issue: 'receiptPending',
  });
  expect(executor.pendingConfirmation(address)?.action.request.key).toBe(
    intent.key,
  );
  await expect(executor.resume(address, notify)).resolves.toMatchObject({
    transactionHash: hash,
  });
  expect(deps.execute).toHaveBeenCalledTimes(1);
});

it('已知交易 ID 短暂不可查询时继续等待原交易', async () => {
  const { deps, executor, notify } = fixture();
  deps.execute.mockResolvedValue({ transactionId: id });
  deps.transaction.mockRejectedValueOnce(new TradeFailure('network'));
  await expect(executor.buy(intent, notify)).resolves.toMatchObject({
    transactionHash: hash,
  });
  expect(deps.lookup).not.toHaveBeenCalled();
  expect(deps.transaction.mock.calls).toEqual([[id], [id]]);
  expect(deps.execute).toHaveBeenCalledTimes(1);
});
