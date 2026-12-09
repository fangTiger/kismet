import { blitzDeployment, blitzRoundTimes } from 'kismet-sdk';
import { toHex } from 'viem';
import { expect, it, vi } from 'vitest';
import { createSignerAuthorization, type BlitzRpc } from './chain';

const previous = toHex(1n, { size: 20 });
const current = toHex(2n, { size: 20 });
const unrelated = toHex(3n, { size: 20 });
const { genesis } = blitzDeployment.config;
const root = BigInt(blitzDeployment.startBlock);
const chainId: number = blitzDeployment.chainId;

function rpcFixture({
  totals = [0n, 0n],
  quarantined = false,
  id = chainId,
  headOffset = 145n,
} = {}) {
  const getBlock = vi.fn(
    async ({
      blockNumber = root + headOffset,
    }: { blockNumber?: bigint } = {}) => ({
      number: blockNumber,
      timestamp: BigInt(genesis) + blockNumber - root,
    }),
  );
  const multicall = vi.fn(async () =>
    totals.map((total, index) => ({
      total,
      params: { signer: index === 0 ? current : previous },
    })),
  );
  const readContract = vi.fn(
    async ({
      functionName,
      blockNumber,
    }: {
      functionName: string;
      blockNumber: bigint;
    }) => {
      if (functionName === 'quarantinedSigners') return quarantined;
      if (functionName === 'scheduledParams') return [1n, { signer: current }];
      if (functionName === 'currentParams')
        return { signer: blockNumber < root + 60n ? previous : current };
      throw new Error('未预期的链读');
    },
  );
  const rpc = {
    getBlock,
    multicall,
    readContract,
    getChainId: async () => id,
  } as unknown as BlitzRpc;
  return {
    getBlock,
    readContract,
    authorize: createSignerAuthorization(rpc, blitzDeployment),
  };
}

const t = Number(blitzRoundTimes(blitzDeployment.config, 0n).close);

it('共享边界允许两个有下注轮各自固定的签名者，拒绝无关地址', async () => {
  const { authorize, getBlock } = rpcFixture({ totals: [10n, 10n] });
  expect(await authorize(t, previous)).toBeUndefined();
  expect(await authorize(t, current)).toBeUndefined();
  expect(await authorize(t, unrelated)).toBe('mismatch');
  expect(getBlock).toHaveBeenCalledTimes(3);
});

it('空轮轮换用生效参数和历史区块推导，不把当前参数套给旧轮', async () => {
  const { authorize, readContract } = rpcFixture();
  expect(await authorize(t, previous)).toBeUndefined();
  expect(readContract).toHaveBeenCalledWith(
    expect.objectContaining({
      functionName: 'currentParams',
      blockNumber: root + 59n,
    }),
  );
  expect(await authorize(t, current)).toBeUndefined();
  expect(await authorize(t, unrelated)).toBe('mismatch');
});

it('拒绝隔离、链头落后和链 ID 错误的签名请求', async () => {
  expect(await rpcFixture({ quarantined: true }).authorize(t, current)).toBe(
    'quarantined',
  );
  expect(await rpcFixture({ headOffset: 119n }).authorize(t, current)).toBe(
    'chain-behind',
  );
  await expect(
    rpcFixture({ id: chainId + 1 }).authorize(t, current),
  ).rejects.toThrow('链 ID');
});
