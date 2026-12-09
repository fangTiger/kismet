import { getAddress, hashTypedData } from 'viem';
import { describe, expect, it } from 'vitest';
import {
  blitzBoundaryRounds,
  blitzDeployment,
  blitzRoundTimes,
  getBlitzDeploymentFromEnv,
  snapshotTypedData,
  voidSnapshotTypedData,
} from '../src/index.js';
import vectors from './fixtures/blitz-eip712.json' with { type: 'json' };

describe('Blitz EIP-712 固定向量', () => {
  const domain = {
    ...vectors.domain,
    verifyingContract: getAddress(vectors.domain.verifyingContract),
  };

  it('计算 Snapshot 摘要', () => {
    const { message, digest } = vectors.Snapshot;
    expect(
      hashTypedData(
        snapshotTypedData(domain, {
          t: BigInt(message.t),
          prices: [
            BigInt(message.prices[0]),
            BigInt(message.prices[1]),
            BigInt(message.prices[2]),
          ],
          evidenceHash: message.evidenceHash as `0x${string}`,
        }),
      ),
    ).toBe(digest);
  });

  it('计算 VoidSnapshot 摘要', () => {
    const { message, digest } = vectors.VoidSnapshot;
    expect(
      hashTypedData(
        voidSnapshotTypedData(domain, {
          t: BigInt(message.t),
          evidenceHash: message.evidenceHash as `0x${string}`,
        }),
      ),
    ).toBe(digest);
  });
});

it('首个边界只有锁定轮，后续边界同时关联结束轮', () => {
  const { config } = blitzDeployment;
  const { open, lock, close } = blitzRoundTimes(config, 0n);
  expect([open, lock, close]).toEqual([1796716680n, 1796716740n, 1796716800n]);
  expect(blitzBoundaryRounds(config, lock)).toEqual({
    lockRound: 0n,
    closeRound: undefined,
  });
  expect(blitzBoundaryRounds(config, close)).toEqual({
    lockRound: 1n,
    closeRound: 0n,
  });
  expect(() => blitzRoundTimes(config, 2n ** 64n)).toThrow();
});

it('本地 Blitz 清单可选，定点参数保持 bigint', () => {
  const env = {
    KISMET_DEPLOYMENT: 'local',
    ARC_RPC_URL: 'http://127.0.0.1:8545',
  };
  expect(getBlitzDeploymentFromEnv(env)).toBeUndefined();
  const manifest = JSON.stringify(blitzDeployment, (_, value) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
  expect(
    getBlitzDeploymentFromEnv({
      ...env,
      KISMET_LOCAL_BLITZ_DEPLOYMENT: manifest,
    }),
  ).toEqual(blitzDeployment);
  expect(() =>
    getBlitzDeploymentFromEnv({
      ...env,
      VERCEL: '1',
      KISMET_LOCAL_BLITZ_DEPLOYMENT: manifest,
    }),
  ).toThrow();
  expect(getBlitzDeploymentFromEnv({ KISMET_DEPLOYMENT: 'drill' })).toBe(
    blitzDeployment,
  );
});
