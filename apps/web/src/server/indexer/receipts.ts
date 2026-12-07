import { randomUUID } from 'node:crypto';
import { and, eq, lte } from 'drizzle-orm';
import type { Address, Hash, TransactionReceipt } from 'viem';
import type { Database } from '../db/client';
import { acquireLease, releaseLease, renewLease } from '../db/locks';
import { rawEvents, receiptQueue } from '../db/schema';
import { IndexerRpcError } from './indexer';

const DEFAULT_MAX_BLOCK_DISTANCE = 5_000n;
const LEASE_TTL_MS = 30_000;
export const DEFAULT_SCHEDULER_BUDGET_MS = 60_000;
export const DEFAULT_RECEIPT_BUDGET_MS = 10_000;
export const RECEIPT_VALIDATION_BUDGET_MS = 25_000;

interface ReceiptDeployment {
  readonly chainId: number;
  readonly startBlock: number;
  readonly addresses: { readonly controller: Address };
}

interface AdvanceOptions {
  readonly deadline: number;
  readonly canContinue: () => Promise<boolean>;
}

export interface ReceiptIndexer {
  readonly deployment: ReceiptDeployment;
  getCursor(): Promise<{ readonly blockNumber: bigint } | undefined>;
  getHead(deadline?: number): Promise<bigint>;
  checkDelay?(): Promise<void>;
  getReceipt(
    hash: Hash,
    deadline?: number,
  ): Promise<TransactionReceipt | undefined>;
  isKismetReceipt(
    receipt: TransactionReceipt,
    deadline?: number,
  ): Promise<boolean>;
  advance(target: bigint, options: AdvanceOptions): Promise<bigint>;
}

export interface ReceiptContext {
  readonly db: Database;
  readonly indexer: ReceiptIndexer;
}

export interface ReceiptSubmissionOptions {
  readonly deadline?: number;
  readonly verificationDeadline?: number;
  readonly maxBlockDistance?: bigint;
  readonly onVerified?: (receipt: TransactionReceipt) => Promise<void>;
}

export type ReceiptStatus =
  | { readonly status: 'indexed'; readonly blockNumber: string }
  | {
      readonly status: 'queued';
      readonly blockNumber: string | null;
      readonly receiptBlockNumber: string;
    };

export function indexLeaseName(
  deployment: Pick<ReceiptDeployment, 'chainId' | 'addresses'>,
) {
  return `indexer:${deployment.chainId}:${deployment.addresses.controller.toLowerCase()}`;
}

function configuredMaxBlockDistance() {
  const value = process.env.INDEX_RECEIPT_MAX_BLOCKS;
  if (value === undefined) return DEFAULT_MAX_BLOCK_DISTANCE;
  if (!/^\d+$/.test(value)) {
    throw new RangeError('INDEX_RECEIPT_MAX_BLOCKS 必须是非负整数');
  }
  return BigInt(value);
}

function indexedStatus(blockNumber: bigint): ReceiptStatus {
  return { status: 'indexed', blockNumber: blockNumber.toString() };
}

function queuedStatus(
  blockNumber: bigint | undefined,
  receiptBlockNumber: bigint,
): ReceiptStatus {
  return {
    status: 'queued',
    blockNumber: blockNumber?.toString() ?? null,
    receiptBlockNumber: receiptBlockNumber.toString(),
  };
}

async function indexedBlock(indexer: ReceiptIndexer) {
  const cursor = await indexer.getCursor();
  if (cursor && cursor.blockNumber >= BigInt(indexer.deployment.startBlock)) {
    return cursor.blockNumber;
  }
}

async function verifiedReceipt(
  indexer: ReceiptIndexer,
  hash: Hash,
  deadline: number,
) {
  const receipt = await indexer.getReceipt(hash, deadline);
  if (
    receipt?.status === 'success' &&
    receipt.transactionHash.toLowerCase() === hash &&
    receipt.blockNumber >= BigInt(indexer.deployment.startBlock) &&
    (await indexer.isKismetReceipt(receipt, deadline))
  ) {
    return receipt;
  }
}

async function withIndexLease<T>(
  { db, indexer }: ReceiptContext,
  deadline: number,
  useLease: (options: AdvanceOptions) => Promise<T>,
): Promise<T | undefined> {
  if (Date.now() >= deadline) return undefined;
  const name = indexLeaseName(indexer.deployment);
  const holder = randomUUID();
  // 单段限流退避可能跨过基础租期，租约须覆盖本轮剩余预算。
  const leaseTtl = () => Math.max(LEASE_TTL_MS, deadline - Date.now());
  if (!(await acquireLease(db, name, holder, leaseTtl()))) return undefined;
  try {
    return await useLease({
      deadline,
      canContinue: async () =>
        Date.now() < deadline &&
        (await renewLease(db, name, holder, leaseTtl())),
    });
  } finally {
    await releaseLease(db, name, holder);
  }
}

/** 校验回执，并沿全局游标推进；尚未覆盖时记入队列。 */
export async function submitReceipt(
  context: ReceiptContext,
  txHash: Hash,
  {
    deadline = Date.now() + DEFAULT_RECEIPT_BUDGET_MS,
    verificationDeadline = Date.now() + RECEIPT_VALIDATION_BUDGET_MS,
    maxBlockDistance = configuredMaxBlockDistance(),
    onVerified,
  }: ReceiptSubmissionOptions = {},
): Promise<ReceiptStatus | undefined> {
  const { db, indexer } = context;
  const hash = txHash.toLowerCase() as Hash;
  const receipt = await verifiedReceipt(indexer, hash, verificationDeadline);
  if (!receipt) return undefined;
  await onVerified?.(receipt);

  const { chainId, startBlock } = indexer.deployment;
  const target = receipt.blockNumber;
  const watermark = await indexedBlock(indexer);
  if (watermark !== undefined && watermark >= target)
    return indexedStatus(watermark);

  if (target - (watermark ?? BigInt(startBlock) - 1n) <= maxBlockDistance) {
    const advanced = await withIndexLease(
      context,
      deadline,
      async (options) => {
        try {
          return await indexer.advance(target, options);
        } catch (error) {
          // 索引器已记录 RPC 告警。已验证的回执排队等待调度重试。
          if (!(error instanceof IndexerRpcError)) throw error;
        }
      },
    );
    if (advanced !== undefined && advanced >= target)
      return indexedStatus(advanced);
  }

  const current = await indexedBlock(indexer);
  if (current !== undefined && current >= target) return indexedStatus(current);
  await db
    .insert(receiptQueue)
    .values({ chainId, txHash: hash, blockNumber: target })
    .onConflictDoNothing();
  return queuedStatus(current, target);
}

/** 已覆盖的回执可通过原始日志查询，未发出日志的交易通过 RPC 验证。 */
export async function getReceiptStatus(
  { db, indexer }: ReceiptContext,
  txHash: Hash,
  verificationDeadline = Date.now() + RECEIPT_VALIDATION_BUDGET_MS,
): Promise<ReceiptStatus | undefined> {
  const hash = txHash.toLowerCase() as Hash;
  const { chainId } = indexer.deployment;
  const [queued] = await db
    .select({ blockNumber: receiptQueue.blockNumber })
    .from(receiptQueue)
    .where(
      and(eq(receiptQueue.chainId, chainId), eq(receiptQueue.txHash, hash)),
    );
  // 调度在推进游标后清理队列，先读队列可避免同时看到旧游标和已清理的队列。
  const current = await indexedBlock(indexer);
  if (queued) {
    return current !== undefined && current >= queued.blockNumber
      ? indexedStatus(current)
      : queuedStatus(current, queued.blockNumber);
  }
  if (current === undefined) return undefined;

  const [event] = await db
    .select({ blockNumber: rawEvents.blockNumber })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.chainId, chainId),
        eq(rawEvents.txHash, hash),
        lte(rawEvents.blockNumber, current),
      ),
    )
    .limit(1);
  if (event) return indexedStatus(current);

  const receipt = await verifiedReceipt(indexer, hash, verificationDeadline);
  if (receipt && receipt.blockNumber <= current) return indexedStatus(current);
}

/** 调度与即时入库共用租约与索引流程，按已提交的水位清理回执队列。 */
export async function processReceiptQueue(
  context: ReceiptContext,
  {
    deadline = Date.now() + DEFAULT_SCHEDULER_BUDGET_MS,
    onProgress,
  }: { deadline?: number; onProgress?: (blocks: bigint) => void } = {},
): Promise<bigint | undefined> {
  return withIndexLease(context, deadline, async (options) => {
    const { db, indexer } = context;
    await indexer.checkDelay?.();
    const before = onProgress
      ? ((await indexer.getCursor())?.blockNumber ??
        BigInt(indexer.deployment.startBlock) - 1n)
      : undefined;
    const head = await indexer.getHead(deadline);
    const current = await indexer.advance(head, options);
    await db
      .delete(receiptQueue)
      .where(
        and(
          eq(receiptQueue.chainId, indexer.deployment.chainId),
          lte(receiptQueue.blockNumber, current),
        ),
      );
    if (before !== undefined)
      onProgress?.(current > before ? current - before : 0n);
    return current;
  });
}
