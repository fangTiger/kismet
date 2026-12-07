import { ftMarketV2Abi } from 'kismet-sdk';
import { erc20Abi } from 'viem';
import type { Database } from '../db/client';
import { selectUnsettledMarkets } from '../indexer/indexer';
import { readSnapshot, type MonitorRpc, type MonitorResult } from './chain';

function amount(reading?: MonitorResult) {
  return reading?.status === 'success' && typeof reading.result === 'bigint'
    ? reading.result
    : undefined;
}

export async function readSolvency({
  db,
  chainId,
  blockNumber,
  rpc,
}: {
  db: Database;
  chainId: number;
  blockNumber?: bigint;
  rpc: Pick<MonitorRpc, 'multicall'>;
}) {
  const monitored = await selectUnsettledMarkets(db, chainId);
  const calls = monitored.flatMap(({ market, collateral }) => [
    {
      address: collateral,
      abi: erc20Abi,
      functionName: 'balanceOf',
      args: [market],
    },
    { address: market, abi: ftMarketV2Abi, functionName: 'totalMarketCap' },
  ]);
  const readings =
    blockNumber !== undefined && calls.length
      ? await readSnapshot(rpc, blockNumber, calls, 'solvency-multicall')
      : [];
  return {
    blockNumber: blockNumber?.toString() ?? null,
    items: monitored.map(({ market }, index) => {
      const balance = amount(readings[index * 2]);
      const cap = amount(readings[index * 2 + 1]);
      if (balance === undefined || cap === undefined)
        return {
          market,
          balance: null,
          totalMarketCap: null,
          difference: null,
        };
      return {
        market,
        balance: balance.toString(),
        totalMarketCap: cap.toString(),
        difference: (balance - cap).toString(),
      };
    }),
  };
}
