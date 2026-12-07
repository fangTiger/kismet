import { expect, it, vi } from 'vitest';
import { sendWithNonceRetry } from '../e2e/injected-wallet';

const hash = `0x${'3'.repeat(64)}` as const;

it('nonce 未变时至多重试三次，并始终使用原 nonce', async () => {
  const nonce = vi.fn().mockResolvedValue(7);
  const send = vi
    .fn()
    .mockRejectedValueOnce({ cause: { code: -32601 } })
    .mockRejectedValueOnce({ status: 429 })
    .mockRejectedValueOnce(new Error('timeout'))
    .mockResolvedValue(hash);
  expect(await sendWithNonceRetry(nonce, send, async () => {})).toBe(hash);
  expect(send.mock.calls).toEqual([[7], [7], [7], [7]]);
});

it('nonce 变化或无法确认时不重发，并清理失败信息中的 RPC URL', async () => {
  for (const next of [
    async () => 8,
    async () => {
      throw new Error('RPC https://private.example/path');
    },
  ]) {
    const nonce = vi.fn().mockResolvedValueOnce(7).mockImplementationOnce(next);
    const send = vi
      .fn()
      .mockRejectedValue(new Error('timeout https://private.example/path'));
    await expect(
      sendWithNonceRetry(nonce, send, async () => {}),
    ).rejects.toThrow(/^测试钱包 RPC 请求失败。$/);
    expect(send).toHaveBeenCalledOnce();
  }
});
