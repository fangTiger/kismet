import {
  blitzBoundaryRounds,
  blitzRoundTimes,
  kismetBlitzAbi,
  type BlitzDeployment,
} from 'kismet-sdk';
import type { Address } from 'viem';
import type { createArcServerClient } from '../arc-rpc';
import type { SignerDenial } from './snapshots';

export const blitzMulticall = '0xcA11bde05977b3631167028862bE2a173976CA11';
export type BlitzRpc = ReturnType<typeof createArcServerClient>;

export function blitzContract(deployment: BlitzDeployment) {
  return { address: deployment.addresses.blitz, abi: kismetBlitzAbi } as const;
}

export function createSignerAuthorization(
  rpc: BlitzRpc,
  deployment: BlitzDeployment,
) {
  const contract = blitzContract(deployment);
  const { config } = deployment;

  return async (
    t: number,
    signer: Address,
  ): Promise<SignerDenial | undefined> => {
    const expected = signer.toLowerCase();
    const [head, chainId] = await Promise.all([
      rpc.getBlock(),
      rpc.getChainId(),
    ]);
    if (chainId !== deployment.chainId)
      throw new Error('Blitz RPC 链 ID 与部署不匹配');
    const blockNumber = head.number;
    if (head.timestamp < BigInt(t)) return 'chain-behind';
    const { lockRound, closeRound } = blitzBoundaryRounds(config, BigInt(t));
    const rounds =
      closeRound === undefined ? [lockRound] : [lockRound, closeRound];
    const [quarantined, infos] = await Promise.all([
      rpc.readContract({
        ...contract,
        blockNumber,
        functionName: 'quarantinedSigners',
        args: [signer],
      }),
      rpc.multicall({
        blockNumber,
        multicallAddress: blitzMulticall,
        allowFailure: false,
        contracts: rounds.map((id) => ({
          ...contract,
          functionName: 'roundInfo' as const,
          args: [id] as const,
        })),
      }),
    ]);
    if (quarantined) return 'quarantined';
    if (
      infos.some(
        (info) =>
          info.total > 0n && info.params.signer.toLowerCase() === expected,
      )
    )
      return undefined;
    const empty = rounds.filter((_, index) => infos[index].total === 0n);
    if (!empty.length) return 'mismatch';

    const [current, [effective, scheduled]] = await Promise.all([
      rpc.readContract({
        ...contract,
        blockNumber,
        functionName: 'currentParams',
      }),
      rpc.readContract({
        ...contract,
        blockNumber,
        functionName: 'scheduledParams',
      }),
    ]);
    const currentRound =
      (head.timestamp - BigInt(config.genesis)) / BigInt(config.period);
    for (const id of empty) {
      if (id >= effective) {
        if (scheduled.signer.toLowerCase() === expected) return undefined;
        continue;
      }
      if (id === currentRound) {
        if (current.signer.toLowerCase() === expected) return undefined;
        continue;
      }
      // 当前参数无法证明已过去的空轮。定位该轮的最后一个区块，
      // 用当时的 currentParams 读取生效签名者，同时纳入已排定的变更。
      const { open, lock } = blitzRoundTimes(config, id);
      let low = BigInt(deployment.startBlock);
      let high = blockNumber;
      while (low < high) {
        const mid = (low + high + 1n) / 2n;
        const { timestamp } = await rpc.getBlock({ blockNumber: mid });
        if (timestamp < lock) low = mid;
        else high = mid - 1n;
      }
      const { timestamp } = await rpc.getBlock({ blockNumber: low });
      if (timestamp < open || timestamp >= lock) continue;
      const params = await rpc.readContract({
        ...contract,
        blockNumber: low,
        functionName: 'currentParams',
      });
      if (params.signer.toLowerCase() === expected) return undefined;
    }
    return 'mismatch';
  };
}
