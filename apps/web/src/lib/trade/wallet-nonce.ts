import type { Address, Hash, Hex } from 'viem';
import { TradeFailure, tradeError } from './errors';

type WalletPayload = { to: Address; data: Hex };

export function createWalletNonceGuard(
  pendingNonce: (account: Address) => Promise<number>,
) {
  const uncertain = new Map<Address, WalletPayload & { nonce: number }>();

  return async (
    account: Address,
    payload: WalletPayload,
    send: (nonce: number) => Promise<Hash>,
  ) => {
    const key = account.toLowerCase() as Address;
    const previous = uncertain.get(key);
    const pending = await pendingNonce(account);
    if (
      previous &&
      (pending !== previous.nonce ||
        previous.to !== payload.to ||
        previous.data !== payload.data)
    )
      throw new TradeFailure('sendUnknown');
    // 即使读节点暂未看到首笔交易，复用 nonce 也能避免同一操作执行两次。
    const nonce = previous?.nonce ?? pending;
    try {
      const hash = await send(nonce);
      uncertain.delete(key);
      return hash;
    } catch (error) {
      if (tradeError(error) !== 'network') throw error;
      uncertain.set(key, { ...payload, nonce });
      throw new TradeFailure('network');
    }
  };
}
