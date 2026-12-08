import { getAddress, hashTypedData } from 'viem';
import { describe, expect, it } from 'vitest';
import vectors from './fixtures/blitz-eip712.json' with { type: 'json' };

describe('Blitz EIP-712 固定向量', () => {
  const domain = {
    ...vectors.domain,
    verifyingContract: getAddress(vectors.domain.verifyingContract),
  };

  it('计算 Snapshot 摘要', () => {
    const { message, digest } = vectors.Snapshot;
    expect(
      hashTypedData({
        domain,
        types: vectors.types,
        primaryType: 'Snapshot',
        message: { ...message, t: BigInt(message.t), prices: message.prices.map(BigInt) },
      }),
    ).toBe(digest);
  });

  it('计算 VoidSnapshot 摘要', () => {
    const { message, digest } = vectors.VoidSnapshot;
    expect(
      hashTypedData({
        domain,
        types: vectors.types,
        primaryType: 'VoidSnapshot',
        message: { ...message, t: BigInt(message.t) },
      }),
    ).toBe(digest);
  });
});
