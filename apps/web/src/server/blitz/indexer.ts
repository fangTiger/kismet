import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, lt, lte } from 'drizzle-orm';
import type { BlitzDeployment } from 'kismet-sdk';
import {
  classifyRpcError,
  retryRpcCall,
  RpcDeadlineExceeded,
} from 'kismet-sdk/server';
import type { Address } from 'viem';
import type { Database, DatabaseTransaction } from '../db/client';
import {
  acquireLease,
  releaseLease,
  renewLease,
  tryAdvisoryXactLock,
} from '../db/locks';
import {
  blitzEvents,
  blitzIndexCheckpoints,
  blitzIndexCursor,
  blitzPositions,
  blitzRounds,
} from '../db/schema';
import { IndexerRpcError, type AdvanceOptions } from '../indexer/indexer';
import type { BlitzRpc } from './chain';
import {
  applyBlitzEvent,
  decodeBlitzEvent,
  type BlitzEvent,
} from './projection';

const DEFAULT_BUDGET_MS = 60_000;
const LEASE_GRACE_MS = 30_000;
const BLOCK_READ_CONCURRENCY = 12;
const DEFAULT_SEGMENT_SIZE = 1_000;
const MAX_SEGMENT_SIZE = 10_000;
const WRITE_BATCH_SIZE = 250;
type Checkpoint = typeof blitzIndexCursor.$inferSelect;

function compareEvents(a: BlitzEvent, b: BlitzEvent) {
  if (a.blockNumber !== b.blockNumber)
    return a.blockNumber < b.blockNumber ? -1 : 1;
  return a.transactionIndex - b.transactionIndex || a.logIndex - b.logIndex;
}

class BlitzChainChanged extends Error {}

export function createBlitzIndexer({
  db,
  rpc,
  deployment,
  segmentSize = DEFAULT_SEGMENT_SIZE,
}: {
  db: Database;
  rpc: Pick<BlitzRpc, 'getBlock' | 'getLogs'>;
  deployment: BlitzDeployment;
  segmentSize?: number;
}) {
  if (
    !Number.isSafeInteger(segmentSize) ||
    segmentSize < 1 ||
    segmentSize > MAX_SEGMENT_SIZE
  )
    throw new RangeError('Blitz 索引区块分段大小无效');
  const { chainId, config } = deployment;
  const verifyingContract = deployment.addresses.blitz.toLowerCase() as Address;
  const domain = { chainId, verifyingContract };
  const first = BigInt(deployment.startBlock);
  const leaseName = `blitz-index:${chainId}:${verifyingContract}`;
  const cursorScope = and(
    eq(blitzIndexCursor.chainId, chainId),
    eq(blitzIndexCursor.verifyingContract, verifyingContract),
  );
  const checkpointScope = and(
    eq(blitzIndexCheckpoints.chainId, chainId),
    eq(blitzIndexCheckpoints.verifyingContract, verifyingContract),
  );
  const eventScope = and(
    eq(blitzEvents.chainId, chainId),
    eq(blitzEvents.verifyingContract, verifyingContract),
  );

  async function getCursor(): Promise<Checkpoint | undefined> {
    const [cursor] = await db
      .select()
      .from(blitzIndexCursor)
      .where(cursorScope);
    return cursor;
  }

  async function writeCursor(tx: DatabaseTransaction, checkpoint: Checkpoint) {
    await tx
      .insert(blitzIndexCursor)
      .values(checkpoint)
      .onConflictDoUpdate({
        target: [blitzIndexCursor.chainId, blitzIndexCursor.verifyingContract],
        set: checkpoint,
      });
  }

  async function readBlock(deadline: number, blockNumber?: bigint) {
    const block = await retryRpcCall(
      () => rpc.getBlock(blockNumber === undefined ? {} : { blockNumber }),
      { deadline },
    );
    if (
      block.hash === null ||
      block.number === null ||
      (blockNumber !== undefined && block.number !== blockNumber)
    )
      throw new Error('Blitz 索引收到无效区块');
    return {
      ...domain,
      blockNumber: block.number,
      blockHash: block.hash,
      blockTimestamp: block.timestamp,
    };
  }

  async function recoverCheckpoint(
    cursor: Checkpoint,
    head: bigint,
    deadline: number,
  ) {
    let upper = cursor.blockNumber;
    while (upper > first) {
      checkDeadline(deadline);
      const checkpoints = await db
        .select()
        .from(blitzIndexCheckpoints)
        .where(
          and(
            checkpointScope,
            lt(blitzIndexCheckpoints.blockNumber, upper),
            lte(blitzIndexCheckpoints.blockNumber, head),
          ),
        )
        .orderBy(desc(blitzIndexCheckpoints.blockNumber))
        .limit(100);
      if (!checkpoints.length) return;
      for (const checkpoint of checkpoints) {
        const canonical = await readBlock(deadline, checkpoint.blockNumber);
        if (checkpoint.blockHash === canonical.blockHash) return checkpoint;
      }
      upper = checkpoints[checkpoints.length - 1].blockNumber;
    }
  }

  async function rewind(
    tx: DatabaseTransaction,
    checkpoint: Checkpoint | undefined,
    deadline: number,
  ) {
    const after = checkpoint?.blockNumber ?? first - 1n;
    const orphaned = and(eventScope, gt(blitzEvents.blockNumber, after));
    const affected = await tx
      .selectDistinct({ roundId: blitzEvents.roundId })
      .from(blitzEvents)
      .where(orphaned);
    const rounds = affected.flatMap(({ roundId }) =>
      roundId === null ? [] : [roundId],
    );
    await tx.delete(blitzEvents).where(orphaned);
    await tx
      .delete(blitzIndexCheckpoints)
      .where(
        and(checkpointScope, gt(blitzIndexCheckpoints.blockNumber, after)),
      );
    for (let offset = 0; offset < rounds.length; offset += WRITE_BATCH_SIZE) {
      const batch = rounds.slice(offset, offset + WRITE_BATCH_SIZE);
      await tx
        .delete(blitzPositions)
        .where(
          and(
            eq(blitzPositions.chainId, chainId),
            eq(blitzPositions.verifyingContract, verifyingContract),
            inArray(blitzPositions.roundId, batch),
          ),
        );
      await tx
        .delete(blitzRounds)
        .where(
          and(
            eq(blitzRounds.chainId, chainId),
            eq(blitzRounds.verifyingContract, verifyingContract),
            inArray(blitzRounds.roundId, batch),
          ),
        );
      const retained = await tx
        .select()
        .from(blitzEvents)
        .where(and(eventScope, inArray(blitzEvents.roundId, batch)))
        .orderBy(
          asc(blitzEvents.blockNumber),
          asc(blitzEvents.transactionIndex),
          asc(blitzEvents.logIndex),
        );
      for (const event of retained) {
        checkDeadline(deadline);
        await applyBlitzEvent(tx, config, event);
      }
    }
    if (checkpoint) await writeCursor(tx, checkpoint);
    else await tx.delete(blitzIndexCursor).where(cursorScope);
  }

  async function fetchSegment(
    fromBlock: bigint,
    toBlock: bigint,
    previous: Checkpoint | undefined,
    deadline: number,
  ) {
    const tip = await readBlock(deadline, toBlock);
    const logs = (
      await retryRpcCall(
        () => rpc.getLogs({ address: verifyingContract, fromBlock, toBlock }),
        { deadline },
      )
    ).filter((log) => log.address.toLowerCase() === verifyingContract);
    const blocks = new Map([[tip.blockNumber, tip]]);
    const heights = [...new Set(logs.map((log) => log.blockNumber))].filter(
      (number) => number !== toBlock,
    );
    for (
      let offset = 0;
      offset < heights.length;
      offset += BLOCK_READ_CONCURRENCY
    ) {
      const batch = await Promise.all(
        heights
          .slice(offset, offset + BLOCK_READ_CONCURRENCY)
          .map((number) => readBlock(deadline, number)),
      );
      for (const block of batch) blocks.set(block.blockNumber, block);
    }
    const events: BlitzEvent[] = logs
      .map((log) => {
        const {
          blockNumber,
          blockHash,
          data,
          topics,
          transactionHash: txHash,
          logIndex,
          transactionIndex,
        } = log;
        const block = blocks.get(blockNumber);
        if (
          log.removed ||
          block?.blockHash !== blockHash ||
          blockNumber < fromBlock ||
          blockNumber > toBlock
        )
          throw new BlitzChainChanged('Blitz 日志与索引区块不属于同一条链');
        const { eventName, args } = decodeBlitzEvent(data, topics);
        return {
          ...domain,
          blockNumber,
          blockHash,
          blockTimestamp: block.blockTimestamp,
          data,
          topics,
          txHash,
          logIndex,
          transactionIndex,
          eventName,
          roundId: args && 'roundId' in args ? args.roundId : null,
          args: JSON.parse(
            JSON.stringify(args ?? {}, (_, value: unknown) =>
              typeof value === 'bigint' ? value.toString() : value,
            ),
          ),
        };
      })
      .sort(compareEvents);
    const [currentTip, currentPrevious] = await Promise.all([
      readBlock(deadline, toBlock),
      previous && readBlock(deadline, previous.blockNumber),
    ]);
    // 确认扫描期间前一水位和分段末区块仍指向同一条链。
    if (
      currentTip.blockHash !== tip.blockHash ||
      currentPrevious?.blockHash !== previous?.blockHash
    )
      throw new BlitzChainChanged('Blitz 索引期间发生链重组');
    return { tip, events };
  }

  async function advance(
    target?: bigint,
    {
      deadline = Date.now() + DEFAULT_BUDGET_MS,
      canContinue,
    }: AdvanceOptions = {},
  ) {
    let cursor = await getCursor();
    const height = () => cursor?.blockNumber ?? first - 1n;
    if (Date.now() >= deadline) return height();
    const holder = randomUUID();
    const leaseTtl = () =>
      Math.max(LEASE_GRACE_MS, deadline - Date.now() + LEASE_GRACE_MS);
    // 同部署有分段写事务时直接跳过，避免等待它持有的租约行锁。
    const acquired = await db.transaction(
      async (tx) =>
        (await tryAdvisoryXactLock(tx, leaseName)) &&
        Date.now() < deadline &&
        acquireLease(tx, leaseName, holder, leaseTtl()),
    );
    if (!acquired) return;
    const renewIndexLease = async (tx: DatabaseTransaction) =>
      (await tryAdvisoryXactLock(tx, leaseName)) &&
      renewLease(tx, leaseName, holder, leaseTtl());
    let canonical = false;
    try {
      cursor = await getCursor();
      if (canContinue && !(await canContinue())) return;
      const head = await readBlock(deadline);
      if (cursor) {
        const tip =
          cursor.blockNumber <= head.blockNumber
            ? await readBlock(deadline, cursor.blockNumber)
            : undefined;
        if (tip?.blockHash !== cursor.blockHash) {
          const checkpoint = await recoverCheckpoint(
            cursor,
            head.blockNumber,
            deadline,
          );
          const rewound = await db.transaction(async (tx) => {
            if (!(await renewIndexLease(tx))) return false;
            await rewind(tx, checkpoint, deadline);
            checkDeadline(deadline);
            return true;
          });
          if (!rewound) return;
          cursor = checkpoint;
        }
      }
      canonical = true;
      const goal =
        target === undefined || target > head.blockNumber
          ? head.blockNumber
          : target;
      let span = BigInt(segmentSize);
      while (height() < goal) {
        checkDeadline(deadline);
        if (canContinue && !(await canContinue())) break;
        const from = height() + 1n;
        const to = from + span - 1n < goal ? from + span - 1n : goal;
        let segment: Awaited<ReturnType<typeof fetchSegment>>;
        try {
          segment = await fetchSegment(from, to, cursor, deadline);
        } catch (error) {
          if (from === to || classifyRpcError(error) !== 'range') throw error;
          span = (to - from + 1n) / 2n;
          continue;
        }
        if (canContinue && !(await canContinue())) break;
        const { tip, events } = segment;
        const applied = await db.transaction(async (tx) => {
          checkDeadline(deadline);
          // 在写事务中校验租约持有者，使过期任务无法覆盖新任务的游标。
          if (!(await renewIndexLease(tx))) return false;
          for (
            let offset = 0;
            offset < events.length;
            offset += WRITE_BATCH_SIZE
          ) {
            const fresh = await tx
              .insert(blitzEvents)
              .values(events.slice(offset, offset + WRITE_BATCH_SIZE))
              .onConflictDoNothing()
              .returning();
            for (const event of fresh.sort(compareEvents)) {
              checkDeadline(deadline);
              await applyBlitzEvent(tx, config, event);
            }
          }
          await tx.insert(blitzIndexCheckpoints).values(tip);
          await writeCursor(tx, tip);
          checkDeadline(deadline);
          return true;
        });
        if (!applied) return;
        cursor = tip;
      }
      return height();
    } catch (error) {
      if (error instanceof RpcDeadlineExceeded)
        return canonical ? height() : undefined;
      if (error instanceof BlitzChainChanged) return;
      throw new IndexerRpcError('推进 Blitz 索引', error);
    } finally {
      await releaseLease(db, leaseName, holder);
    }
  }

  return { getCursor, advance };
}

function checkDeadline(deadline: number) {
  if (Date.now() >= deadline) throw new RpcDeadlineExceeded();
}
