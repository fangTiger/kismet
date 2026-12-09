import { randomUUID } from 'node:crypto';
import { and, eq, exists, gte, isNull, lte } from 'drizzle-orm';
import type { BlitzDeployment } from 'kismet-sdk';
import {
  decodeFunctionData,
  erc20Abi,
  parseEventLogs,
  type Address,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import type { Database } from '../db/client';
import { acquireLease, releaseLease, renewLease } from '../db/locks';
import { blitzIndexCursor, rawEvents, receiptQueue } from '../db/schema';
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

type ReceiptWatermark = Pick<ReceiptIndexer, 'getCursor'> & {
  readonly deployment: { readonly startBlock: number };
};

type BlitzCheckpoint = { blockNumber: bigint; blockHash: Hash };

export interface BlitzReceiptIndexer {
  readonly deployment: BlitzDeployment;
  getCursor(): Promise<BlitzCheckpoint | undefined>;
  getBlockHash(
    blockNumber: bigint,
    deadline: number,
  ): Promise<Hash | undefined>;
  advance(
    target: bigint,
    options: { deadline: number },
  ): Promise<bigint | undefined>;
  getTransactionInput(hash: Hash, deadline: number): Promise<Hex>;
}

export interface ReceiptContext {
  readonly db: Database;
  readonly indexer: ReceiptIndexer;
  readonly blitz?: BlitzReceiptIndexer;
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

async function indexedBlock(indexer: ReceiptWatermark) {
  const cursor = await indexer.getCursor();
  if (cursor && cursor.blockNumber >= BigInt(indexer.deployment.startBlock)) {
    return cursor.blockNumber;
  }
}

async function canonicalBlitzBlock(
  indexer: BlitzReceiptIndexer,
  cursor: BlitzCheckpoint | undefined,
  deadline: number,
  receipt?: TransactionReceipt,
) {
  if (!cursor || Date.now() >= deadline) return undefined;
  try {
    const blockHash = await indexer.getBlockHash(cursor.blockNumber, deadline);
    if (blockHash !== cursor.blockHash) return undefined;
    if (receipt && receipt.blockNumber <= cursor.blockNumber) {
      const receiptHash =
        receipt.blockNumber === cursor.blockNumber
          ? blockHash
          : await indexer.getBlockHash(receipt.blockNumber, deadline);
      if (receiptHash !== receipt.blockHash) return undefined;
    }
  } catch (error) {
    if (error instanceof IndexerRpcError) return undefined;
    throw error;
  }
  // 读链期间索引可能已回滚或推进，只返回本次核对过的检查点。
  const latest = await indexer.getCursor();
  if (
    latest?.blockNumber === cursor.blockNumber &&
    latest.blockHash === cursor.blockHash
  )
    return cursor.blockNumber;
}

const lower = (address: Address) => address.toLowerCase() as Address;

async function isBlitzReceipt(
  indexer: BlitzReceiptIndexer,
  receipt: TransactionReceipt,
  deadline: number,
) {
  const { addresses, config, startBlock } = indexer.deployment;
  if (!receipt.to || receipt.blockNumber < BigInt(startBlock)) return false;
  const to = lower(receipt.to);
  const blitz = lower(addresses.blitz);
  if (to === blitz) return true;
  const usdc = lower(config.usdc);
  if (to !== usdc) return false;

  const approvals = parseEventLogs({
    abi: erc20Abi,
    eventName: 'Approval',
    logs: receipt.logs.filter(({ address }) => lower(address) === usdc),
  });
  const matches = approvals.filter(
    ({ args }) =>
      lower(args.owner) === lower(receipt.from) &&
      lower(args.spender) === blitz,
  );
  if (matches.length === 0) return false;
  const data = await indexer.getTransactionInput(
    receipt.transactionHash,
    deadline,
  );
  try {
    const decoded = decodeFunctionData({ abi: erc20Abi, data });
    return (
      decoded.functionName === 'approve' &&
      lower(decoded.args[0]) === blitz &&
      matches.some(({ args }) => args.value === decoded.args[1])
    );
  } catch {
    return false;
  }
}

async function verifiedReceipt(
  { indexer, blitz }: ReceiptContext,
  hash: Hash,
  deadline: number,
) {
  const receipt = await indexer.getReceipt(hash, deadline);
  if (
    receipt?.status !== 'success' ||
    receipt.transactionHash.toLowerCase() !== hash
  )
    return undefined;
  if (
    blitz?.deployment.chainId === indexer.deployment.chainId &&
    (await isBlitzReceipt(blitz, receipt, deadline))
  )
    return { receipt, blitz };
  if (
    receipt.blockNumber >= BigInt(indexer.deployment.startBlock) &&
    (await indexer.isKismetReceipt(receipt, deadline))
  ) {
    return { receipt, blitz: undefined };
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
  const verified = await verifiedReceipt(context, hash, verificationDeadline);
  if (!verified) return undefined;
  const { receipt, blitz } = verified;
  await onVerified?.(receipt);

  const { chainId, startBlock } = (blitz ?? indexer).deployment;
  const target = receipt.blockNumber;
  const checkpoint = await blitz?.getCursor();
  const watermark = blitz
    ? await canonicalBlitzBlock(
        blitz,
        checkpoint,
        verificationDeadline,
        receipt,
      )
    : await indexedBlock(indexer);
  if (watermark !== undefined && watermark >= target)
    return indexedStatus(watermark);

  // 失效分支的水位仅用于判断能否尝试推进，由 Blitz 索引器负责回滚。
  const attemptedFrom =
    checkpoint?.blockNumber ?? watermark ?? BigInt(startBlock) - 1n;
  if (target - attemptedFrom <= maxBlockDistance) {
    let advanced: bigint | undefined;
    try {
      advanced = blitz
        ? await blitz.advance(target, { deadline })
        : await withIndexLease(context, deadline, (options) =>
            indexer.advance(target, options),
          );
    } catch (error) {
      // 已验证的回执排队等待调度重试。
      if (!(error instanceof IndexerRpcError)) throw error;
    }
    if (!blitz && advanced !== undefined && advanced >= target)
      return indexedStatus(advanced);
  }

  const current = blitz
    ? await canonicalBlitzBlock(
        blitz,
        await blitz.getCursor(),
        verificationDeadline,
        receipt,
      )
    : await indexedBlock(indexer);
  if (current !== undefined && current >= target) return indexedStatus(current);
  const queued = db.insert(receiptQueue).values({
    chainId,
    txHash: hash,
    blockNumber: target,
    blitz: blitz && lower(blitz.deployment.addresses.blitz),
  });
  if (blitz)
    await queued.onConflictDoUpdate({
      target: [receiptQueue.chainId, receiptQueue.txHash],
      set: {
        blockNumber: target,
        blitz: lower(blitz.deployment.addresses.blitz),
      },
    });
  else await queued.onConflictDoNothing();
  return queuedStatus(current, target);
}

/** 已覆盖的回执可通过原始日志查询，未发出日志的交易通过 RPC 验证。 */
export async function getReceiptStatus(
  context: ReceiptContext,
  txHash: Hash,
  verificationDeadline = Date.now() + RECEIPT_VALIDATION_BUDGET_MS,
): Promise<(ReceiptStatus & { blitz?: true }) | undefined> {
  const { db, indexer, blitz } = context;
  const hash = txHash.toLowerCase() as Hash;
  const { chainId } = indexer.deployment;
  const [queued] = await db
    .select({
      blockNumber: receiptQueue.blockNumber,
      blitz: receiptQueue.blitz,
    })
    .from(receiptQueue)
    .where(
      and(eq(receiptQueue.chainId, chainId), eq(receiptQueue.txHash, hash)),
    );
  // 调度在推进游标后清理队列，先读队列可避免同时看到旧游标和已清理的队列。
  if (queued) {
    if (queued.blitz === null) {
      const current = await indexedBlock(indexer);
      return current !== undefined && current >= queued.blockNumber
        ? indexedStatus(current)
        : queuedStatus(current, queued.blockNumber);
    }
    if (!blitz || lower(blitz.deployment.addresses.blitz) !== queued.blitz)
      return undefined;
    const checkpoint = await blitz.getCursor();
    const verified =
      checkpoint && checkpoint.blockNumber >= queued.blockNumber
        ? await verifiedReceipt(context, hash, verificationDeadline)
        : undefined;
    const receipt = verified?.blitz && verified.receipt;
    const current = await canonicalBlitzBlock(
      blitz,
      checkpoint,
      verificationDeadline,
      receipt,
    );
    const status =
      receipt && current !== undefined && current >= receipt.blockNumber
        ? indexedStatus(current)
        : queuedStatus(current, receipt?.blockNumber ?? queued.blockNumber);
    return { ...status, blitz: true };
  }
  const [marketBlock, checkpoint] = await Promise.all([
    indexedBlock(indexer),
    blitz?.getCursor(),
  ]);
  if (marketBlock === undefined && checkpoint === undefined) return undefined;

  if (marketBlock !== undefined) {
    const [event] = await db
      .select({ blockNumber: rawEvents.blockNumber })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.chainId, chainId),
          eq(rawEvents.txHash, hash),
          lte(rawEvents.blockNumber, marketBlock),
        ),
      )
      .limit(1);
    if (event) return indexedStatus(marketBlock);
  }

  const verified = await verifiedReceipt(context, hash, verificationDeadline);
  const block = verified?.blitz
    ? await canonicalBlitzBlock(
        verified.blitz,
        checkpoint,
        verificationDeadline,
        verified.receipt,
      )
    : marketBlock;
  if (
    verified &&
    block !== undefined &&
    verified.receipt.blockNumber <= block
  ) {
    const status = indexedStatus(block);
    return verified.blitz ? { ...status, blitz: true } : status;
  }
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
          isNull(receiptQueue.blitz),
          lte(receiptQueue.blockNumber, current),
        ),
      );
    if (before !== undefined)
      onProgress?.(current > before ? current - before : 0n);
    return current;
  });
}

export async function clearBlitzReceiptQueue(
  db: Database,
  deployment: BlitzDeployment,
  current?: bigint,
) {
  if (current === undefined) return;
  const blitz = lower(deployment.addresses.blitz);
  // 推进释放租约后，另一任务可能已经回滚游标。
  const covered = db
    .select({ blockNumber: blitzIndexCursor.blockNumber })
    .from(blitzIndexCursor)
    .where(
      and(
        eq(blitzIndexCursor.chainId, deployment.chainId),
        eq(blitzIndexCursor.verifyingContract, blitz),
        gte(blitzIndexCursor.blockNumber, receiptQueue.blockNumber),
      ),
    );
  await db
    .delete(receiptQueue)
    .where(
      and(
        eq(receiptQueue.chainId, deployment.chainId),
        eq(receiptQueue.blitz, blitz),
        lte(receiptQueue.blockNumber, current),
        exists(covered),
      ),
    );
}
