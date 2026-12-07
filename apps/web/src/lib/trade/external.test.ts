import { expect, it, vi } from 'vitest';
import type { Config } from 'wagmi';
import { walletChain } from '../wallet-config';
import { externalTradeExecutor } from './external';

const mocks = vi.hoisted(() => ({
  account: '0x0000000000000000000000000000000000000001',
  hash: `0x${'a'.repeat(64)}`,
  call: vi.fn(),
  receipt: vi.fn(),
  send: vi.fn(),
}));

vi.mock('wagmi/actions', () => ({
  getAccount: () => ({ address: mocks.account, chainId: walletChain.id }),
  sendTransaction: mocks.send,
}));
vi.mock('../market-rpc', () => ({
  arcRpc: {
    call: mocks.call,
    getTransactionCount: async () => 7,
    getTransactionReceipt: mocks.receipt,
  },
}));
vi.mock('./chain', () => ({ readTradeHead: async () => ({ fees: {} }) }));

it('回滚后用前一区块重放，保留失败原因和原哈希且不重发', async () => {
  mocks.call.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('RouterSlippage'));
  mocks.send.mockResolvedValueOnce(mocks.hash);
  mocks.receipt.mockResolvedValueOnce({ status: 'reverted', blockNumber: 42n });

  const executor = externalTradeExecutor({} as Config, async () => {});
  const account = mocks.account as `0x${string}`;
  const notify = vi.fn();
  await expect(executor.buy({
    key: 'reverted-buy', account, router: account, market: account,
    tokenId: 1n, amount: 1_000_000n, minimum: 1n,
  }, notify)).rejects.toThrow('RouterSlippage');
  expect(mocks.call).toHaveBeenLastCalledWith(expect.objectContaining({
    account,
    blockNumber: 41n,
  }));
  expect(notify).toHaveBeenLastCalledWith({
    phase: 'failure', issue: 'slippage', hash: mocks.hash,
  });
  expect(mocks.send).toHaveBeenCalledOnce();
});
