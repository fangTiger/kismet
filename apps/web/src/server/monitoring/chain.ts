import { logServerError } from 'kismet-sdk/server';
import type { Abi, Address } from 'viem';

export interface MonitorCall {
  abi: Abi;
  address: Address;
  functionName: string;
  args?: readonly unknown[];
}

export type MonitorResult =
  | { status: 'success'; result: unknown }
  | { status: 'failure'; error?: unknown };

export interface MonitorRpc {
  getBlockNumber(options: { cacheTime: number }): Promise<bigint>;
  multicall(options: {
    contracts: readonly MonitorCall[];
    blockNumber: bigint;
    deployless: true;
  }): Promise<readonly MonitorResult[]>;
}

/** 只返回同一高度的快照，RPC 错误保留为未知。 */
export async function readSnapshot(
  rpc: Pick<MonitorRpc, 'multicall'>,
  blockNumber: bigint,
  contracts: readonly MonitorCall[],
  operation: 'solvency-multicall' | 'governance-multicall',
): Promise<readonly MonitorResult[]> {
  try {
    const results = await rpc.multicall({
      contracts,
      blockNumber,
      deployless: true,
    });
    const firstFailure = results.find(
      (entry) => entry.status === 'failure' && entry.error,
    );
    if (firstFailure?.status === 'failure')
      logServerError('monitoring', operation, firstFailure.error, {
        level: 'warn',
      });
    return results;
  } catch (error) {
    logServerError('monitoring', operation, error, { level: 'warn' });
    return [];
  }
}
