import { logServerError } from 'kismet-sdk/server';
import { and, asc, eq, gt, isNull, lte, sql } from 'drizzle-orm';
import { ftControllerV2Abi, kismetAdaptorAbi } from 'kismet-sdk';
import {
  concatHex,
  encodeFunctionData,
  encodePacked,
  getAddress,
  parseAbi,
  size,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
} from 'viem';
import type { Database } from '../db/client';
import { questions } from '../db/schema';

export const MULTISEND_CALL_ONLY = '0x9641d764fc13c8B624c04430C7356C1C7C8102e2';

const safeAbi = parseAbi([
  'function nonce() view returns (uint256)',
  'function getTransactionHash(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, uint256 txNonce) view returns (bytes32)',
]);
const multisendAbi = parseAbi([
  'function multiSend(bytes transactions) payable',
]);

export interface SafeFinaliseExport {
  safe: Address;
  questionIds: Hash[];
  to: Address;
  value: '0';
  data: Hex;
  operation: 1;
  safeTxGas: '0';
  baseGas: '0';
  gasPrice: '0';
  gasToken: Address;
  refundReceiver: Address;
  nonce: string;
  safeTxHash: Hash;
  previousInvalidated: boolean;
  command: string;
}

interface SafeFinaliseOptions {
  db: Database;
  rpc: Pick<PublicClient, 'readContract' | 'call' | 'getBlock'>;
  deployment: {
    chainId: number;
    addresses: { adaptor: Address; controller: Address };
  };
  safe: Address;
  batchSize?: number;
  previousSafeTxHash?: Hash;
  reportSimulationFailure?: (questionId: Hash) => Promise<void>;
}

/** 每次读取重新生成首批待终裁交易，以同一区块的状态和 Safe nonce 绑定签名。 */
export async function exportSafeFinalisations({
  db,
  rpc,
  deployment,
  safe: safeAddress,
  batchSize = 10,
  previousSafeTxHash,
  reportSimulationFailure,
}: SafeFinaliseOptions): Promise<SafeFinaliseExport | null> {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10)
    throw new RangeError('每批终裁数量须为 1 至 10');
  const safe = getAddress(safeAddress);
  const { adaptor, controller } = deployment.addresses;
  const { number: blockNumber, timestamp } = await rpc.getBlock();
  const adaptorContract = {
    address: adaptor,
    abi: kismetAdaptorAbi,
    blockNumber,
  } as const;
  const controllerContract = {
    address: controller,
    abi: ftControllerV2Abi,
    blockNumber,
  } as const;
  const disputeWindow = await rpc.readContract({
    ...adaptorContract,
    functionName: 'DISPUTE_WINDOW',
  });

  const candidates = await db
    .select({ questionId: questions.questionId })
    .from(questions)
    .where(
      and(
        eq(questions.chainId, deployment.chainId),
        sql`lower(${questions.oracle}) = ${adaptor.toLowerCase()}`,
        eq(questions.status, 'resolved'),
        gt(questions.answer, 0n),
        isNull(questions.finalisedAt),
        lte(questions.resolvedAt, timestamp - disputeWindow),
      ),
    )
    .orderBy(asc(questions.resolvedAt), asc(questions.questionId));

  const questionIds: Hash[] = [];
  const transactions: Hex[] = [];
  for (const { questionId } of candidates) {
    // 索引水位可能暂未反映近期撤销、改判或终裁，以链上快照为准。
    const [answer, finalised, resolvedAt] = await Promise.all([
      rpc.readContract({
        ...controllerContract,
        functionName: 'getOutcomeAnswer',
        args: [questionId],
      }),
      rpc.readContract({
        ...controllerContract,
        functionName: 'isFinalised',
        args: [questionId],
      }),
      rpc.readContract({
        ...adaptorContract,
        functionName: 'resolvedAt',
        args: [questionId],
      }),
    ]);
    if (
      answer === 0n ||
      finalised ||
      resolvedAt === 0n ||
      timestamp < resolvedAt + disputeWindow
    )
      continue;

    const data = encodeFunctionData({
      abi: kismetAdaptorAbi,
      functionName: 'finalise',
      args: [questionId],
    });
    try {
      await rpc.call({ account: safe, to: adaptor, data, blockNumber });
    } catch (error) {
      logServerError('market-operations', 'simulate-safe-finalisation', error, {
        level: 'warn',
      });
      await reportSimulationFailure?.(questionId);
      continue;
    }
    questionIds.push(questionId);
    transactions.push(
      encodePacked(
        ['uint8', 'address', 'uint256', 'uint256', 'bytes'],
        [0, adaptor, 0n, BigInt(size(data)), data],
      ),
    );
    if (questionIds.length === batchSize) break;
  }
  if (transactions.length === 0) return null;

  const to = MULTISEND_CALL_ONLY;
  const operation = 1;
  const data = encodeFunctionData({
    abi: multisendAbi,
    functionName: 'multiSend',
    args: [concatHex(transactions)],
  });
  const safeContract = { address: safe, abi: safeAbi, blockNumber } as const;
  const nonce = await rpc.readContract({
    ...safeContract,
    functionName: 'nonce',
  });
  const safeTxHash = await rpc.readContract({
    ...safeContract,
    functionName: 'getTransactionHash',
    args: [
      to,
      0n,
      data,
      operation,
      0n,
      0n,
      0n,
      zeroAddress,
      zeroAddress,
      nonce,
    ],
  });
  return {
    safe,
    questionIds,
    to,
    value: '0',
    data,
    operation,
    safeTxGas: '0',
    baseGas: '0',
    gasPrice: '0',
    gasToken: zeroAddress,
    refundReceiver: zeroAddress,
    nonce: nonce.toString(),
    safeTxHash,
    previousInvalidated:
      previousSafeTxHash !== undefined &&
      previousSafeTxHash.toLowerCase() !== safeTxHash.toLowerCase(),
    command: [
      'bash contracts/script/safe-exec.sh --rpc-url "$ARC_TESTNET_RPC_URL"',
      `--safe ${safe} --to ${to} --data ${data} --operation delegatecall`,
      `--expect-safe-nonce ${nonce} --expect-safe-tx-hash ${safeTxHash}`,
      '--owner-key SAFE_OWNER_1_PRIVATE_KEY --owner-key SAFE_OWNER_2_PRIVATE_KEY',
      '--executor-key SAFE_EXECUTOR_PRIVATE_KEY',
    ].join(' '),
  };
}
