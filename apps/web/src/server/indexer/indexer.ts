import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import {
  createArcTestnet,
  ftControllerV2Abi,
  ftMarketV2Abi,
  getDeploymentFromEnv,
  powerCurveAbi,
} from 'kismet-sdk';
import {
  classifyRpcError,
  logServerError,
  retryRpcCall,
  RpcDeadlineExceeded,
} from 'kismet-sdk/server';
import {
  BaseError,
  ContractFunctionZeroDataError,
  createPublicClient,
  erc20Abi,
  parseEventLogs,
  toEventSelector,
  toFunctionSelector,
  TransactionReceiptNotFoundError,
  type Address,
  type Hash,
  type Log,
  type PublicClient,
  type TransactionReceipt,
} from 'viem';
import { arcRpcTransport } from '../arc-rpc';
import type { Database } from '../db/client';
import { tryAdvisoryXactLock } from '../db/locks';
import {
  curveSnapshots,
  governanceEvents,
  indexCursor,
  markets,
  questions,
  rawEvents,
  usdcFlows,
} from '../db/schema';
import { createAlertSink, type AlertSink } from '../monitoring/alerts';
import { invalidatePredatingInvitations } from '../points/invitations';
import {
  compareEvents,
  decodeCollateral,
  decodeMarket,
  fixedAddresses,
  lower,
  marketCreated,
  routerSet,
  transferAbi,
  type IndexDeployment,
  type RawEvent,
} from './events';
import { clearProjections, Projector } from './projection';

export type IndexerRpc = Pick<
  PublicClient,
  | 'getBlockNumber'
  | 'getBlock'
  | 'getLogs'
  | 'getTransactionReceipt'
  | 'readContract'
  | 'getTransaction'
>;
type CurveSnapshot = typeof curveSnapshots.$inferInsert;
type MinedLog = Log<bigint, number, false>;

const maxSegmentSize = 10_000;
const rebuildBatchSize = 500;
const addressBatchSize = 80;
const defaultReadConcurrency = 4;
const delayThresholdMs = 45 * 60_000;
const skimSelector = toFunctionSelector('skim()');
const claimSelector = toFunctionSelector('claim(address,uint256[],uint256[])');
const claimAllSelector = toFunctionSelector('claimAllSimple(address,address)');
const collateralTransferTopic = toEventSelector(transferAbi[0]);
const marketTopics = new Set(
  ftMarketV2Abi.filter((item) => item.type === 'event').map(toEventSelector),
);

export interface IndexerOptions {
  db: Database;
  rpc: IndexerRpc;
  deployment: IndexDeployment;
  segmentSize?: number;
  readConcurrency?: number;
  retryDelayMs?: number;
}

export interface AdvanceOptions {
  deadline?: number;
  canContinue?: () => Promise<boolean>;
}

export class IndexerRpcError extends Error {
  constructor(
    readonly operation: string,
    cause: unknown,
  ) {
    super(`索引 RPC 调用失败：${operation}`, { cause });
    this.name = 'IndexerRpcError';
  }
}

class IndexLogRangeError extends IndexerRpcError {}

function batches<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let offset = 0; offset < items.length; offset += size)
    result.push(items.slice(offset, offset + size));
  return result;
}

function logKey(log: MinedLog) {
  return `${lower(log.transactionHash)}:${log.logIndex}`;
}

function cursorState(connection: Database, chainId: number) {
  return connection
    .select()
    .from(indexCursor)
    .where(eq(indexCursor.chainId, chainId));
}

/** 活跃市场均需检查。终裁或超时后在索引确认奖池结清时退出。 */
export function selectUnsettledMarkets(db: Database, chainId: number) {
  return db
    .select({ market: markets.market, collateral: markets.collateral })
    .from(markets)
    .leftJoin(
      questions,
      and(
        eq(questions.chainId, markets.chainId),
        eq(questions.questionId, markets.questionId),
      ),
    )
    .where(
      and(
        eq(markets.chainId, chainId),
        or(
          isNull(questions.status),
          inArray(questions.status, ['unresolved', 'resolved']),
          gt(markets.totalMarketCap, 0n),
        ),
      ),
    );
}

export function createIndexer({
  db,
  rpc,
  deployment,
  segmentSize = maxSegmentSize,
  readConcurrency = defaultReadConcurrency,
  retryDelayMs = 250,
}: IndexerOptions) {
  if (!Number.isSafeInteger(segmentSize) || segmentSize <= 0)
    throw new RangeError('索引跨度必须为正整数');
  if (!Number.isSafeInteger(readConcurrency) || readConcurrency <= 0)
    throw new RangeError('索引读取并发必须为正整数');
  if (!Number.isSafeInteger(deployment.startBlock) || deployment.startBlock < 0)
    throw new RangeError('部署起始区块无效');
  const { chainId, startBlock } = deployment;
  const controller = lower(deployment.addresses.controller);
  const collateral = lower(deployment.config.collateral);
  const first = BigInt(startBlock);
  const lockName = `indexer-write:${chainId}`;
  const fixed = fixedAddresses(deployment);

  async function rpcCall<T>(
    operation: string,
    call: () => Promise<T>,
    deadline?: number,
    splitOnRange = false,
  ): Promise<T> {
    try {
      return await retryRpcCall(call, { deadline, retryDelayMs });
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) throw error;
      if (error instanceof RpcDeadlineExceeded) {
        logServerError('indexer', operation, error, { level: 'warn' });
        if (deadline !== undefined) throw error;
      } else if (splitOnRange && classifyRpcError(error) === 'range') {
        throw new IndexLogRangeError(operation, error);
      } else {
        logServerError('indexer', operation, error);
      }
      throw new IndexerRpcError(operation, error);
    }
  }

  function recordAlert(
    type: string,
    details: Record<string, unknown>,
    now = new Date(),
  ) {
    return createAlertSink(db, { now: () => now })({
      level: 'warning',
      type,
      subject: controller,
      details,
    });
  }

  function recordRpcFailure(error: IndexerRpcError) {
    if (error instanceof IndexLogRangeError)
      logServerError('indexer', error.operation, error);
    return recordAlert('indexer-rpc', { message: error.message });
  }

  async function getCursor(connection: Database = db) {
    const [cursor] = await cursorState(connection, chainId);
    if (cursor && cursor.controller !== controller)
      throw new Error('数据库游标已绑定同链的另一套合约部署');
    return cursor;
  }

  async function readHead(deadline?: number) {
    const head = await rpcCall(
      '读取链头',
      () => rpc.getBlockNumber({ cacheTime: 0 }),
      deadline,
    );
    // 观察到的链头与成功提交的水位独立记录。
    await db
      .update(indexCursor)
      .set({ headBlock: head })
      .where(
        and(
          eq(indexCursor.chainId, chainId),
          eq(indexCursor.controller, controller),
          lt(indexCursor.headBlock, head),
        ),
      );
    return head;
  }

  async function checkDelay(now = new Date()) {
    const cursor = await getCursor();
    if (
      cursor?.lastSuccessAt &&
      now.getTime() - cursor.lastSuccessAt.getTime() > delayThresholdMs
    ) {
      await recordAlert(
        'indexer-delay',
        {
          message: '索引超过 45 分钟未成功推进',
          blockNumber: cursor.blockNumber.toString(),
          headBlock: cursor.headBlock.toString(),
          lastSuccessAt: cursor.lastSuccessAt.toISOString(),
        },
        now,
      );
    }
  }

  async function getHead(deadline?: number) {
    try {
      return await readHead(deadline);
    } catch (error) {
      if (error instanceof RpcDeadlineExceeded)
        throw new IndexerRpcError('读取链头超时', error);
      if (error instanceof IndexerRpcError) await recordRpcFailure(error);
      throw error;
    }
  }

  async function getRouters() {
    const rows = await db
      .select({ args: governanceEvents.args })
      .from(governanceEvents)
      .where(
        and(
          eq(governanceEvents.chainId, chainId),
          eq(governanceEvents.address, controller),
          eq(governanceEvents.eventName, 'RouterSet'),
        ),
      );
    return rows.map((row) => lower(row.args.newRouter as Address));
  }

  async function fetchSegment(
    fromBlock: bigint,
    toBlock: bigint,
    deadline?: number,
  ) {
    const range = { fromBlock, toBlock };
    const [knownMarkets, routers, discovery] = await Promise.all([
      db
        .select({ market: markets.market, collateral: markets.collateral })
        .from(markets)
        .where(eq(markets.chainId, chainId)),
      getRouters(),
      rpcCall(
        '发现新市场与 Router',
        () =>
          rpc.getLogs({
            ...range,
            address: controller,
            events: [marketCreated, routerSet],
            strict: true,
          }),
        deadline,
        true,
      ),
    ]);
    const collateralMarkets = new Set(
      knownMarkets
        .filter((row) => row.collateral === collateral)
        .map((row) => row.market),
    );
    const marketAddresses = new Set(knownMarkets.map((row) => row.market));
    const newCurves = new Map<Address, bigint>();
    for (const log of discovery) {
      if (log.eventName === 'CreateNewMarket') {
        const { market, curve, collateral: marketCollateral } = log.args;
        marketAddresses.add(lower(market));
        if (lower(marketCollateral) === collateral)
          collateralMarkets.add(lower(market));
        const address = lower(curve);
        if (
          address !==
          (deployment.addresses.curve && lower(deployment.addresses.curve))
        ) {
          newCurves.set(address, log.blockNumber);
        }
      }
      if (log.eventName === 'RouterSet')
        routers.push(lower(log.args.newRouter));
    }

    const incoming: MinedLog[] = [];
    const addLogs = (part: MinedLog[]) => {
      incoming.push(...part);
    };
    const addresses = [...new Set([...fixed, ...routers, ...marketAddresses])];
    for (const batch of batches(addresses, addressBatchSize)) {
      addLogs(
        await rpcCall(
          '读取协议日志',
          () => rpc.getLogs({ ...range, address: batch }),
          deadline,
          true,
        ),
      );
    }
    for (const batch of batches([...collateralMarkets], addressBatchSize)) {
      const parts = await Promise.allSettled([
        rpcCall(
          '读取市场转出 USDC',
          () =>
            rpc.getLogs({
              ...range,
              address: collateral,
              event: transferAbi[0],
              args: { from: batch },
              strict: true,
            }),
          deadline,
          true,
        ),
        rpcCall(
          '读取市场转入 USDC',
          () =>
            rpc.getLogs({
              ...range,
              address: collateral,
              event: transferAbi[0],
              args: { to: batch },
              strict: true,
            }),
          deadline,
          true,
        ),
      ]);
      for (const part of parts) {
        if (
          part.status === 'rejected' &&
          part.reason instanceof IndexLogRangeError
        )
          throw part.reason;
      }
      for (const part of parts) {
        if (part.status === 'rejected') throw part.reason;
        addLogs(part.value);
      }
    }
    const logs = [
      ...new Map(incoming.map((log) => [logKey(log), log])).values(),
    ];
    if (logs.some((log) => log.removed))
      throw new Error('最终区块返回了已撤销日志');
    const timestamps = new Map<bigint, bigint>();
    for (const log of [...discovery, ...incoming]) {
      if (log.blockTimestamp != null)
        timestamps.set(log.blockNumber, log.blockTimestamp);
    }
    const blockNumbers = [
      ...new Set([
        ...logs
          .filter((log) => !timestamps.has(log.blockNumber))
          .map((log) => log.blockNumber),
        toBlock,
      ]),
    ];
    let blockTimestamp: bigint | undefined;
    for (const batch of batches(blockNumbers, readConcurrency)) {
      await Promise.all(
        batch.map(async (blockNumber) => {
          const block = await rpcCall(
            '读取区块时间',
            () => rpc.getBlock({ blockNumber }),
            deadline,
          );
          if (blockNumber === toBlock) blockTimestamp = block.timestamp;
          if (!timestamps.has(blockNumber))
            timestamps.set(blockNumber, block.timestamp);
        }),
      );
    }
    const events: RawEvent[] = logs
      .map((log) => ({
        chainId,
        address: lower(log.address),
        data: log.data,
        topics: log.topics,
        blockNumber: log.blockNumber,
        transactionIndex: log.transactionIndex,
        txHash: lower(log.transactionHash),
        logIndex: log.logIndex,
        blockTimestamp: log.blockTimestamp ?? timestamps.get(log.blockNumber)!,
        marketPoolAfter: null,
        marketCall: null,
        collateralFromMarket: false,
        collateralToMarket: false,
      }))
      .sort(compareEvents);

    const snapshots: CurveSnapshot[] = [];
    if (newCurves.size > 0) {
      const cached = await db
        .select({ address: curveSnapshots.address })
        .from(curveSnapshots)
        .where(
          and(
            eq(curveSnapshots.chainId, chainId),
            inArray(curveSnapshots.address, [...newCurves.keys()]),
          ),
        );
      for (const row of cached) newCurves.delete(row.address);
      for (const [address, blockNumber] of newCurves) {
        const params = await rpcCall(
          '读取不可变曲线参数',
          () =>
            rpc.readContract({
              address,
              abi: powerCurveAbi,
              functionName: 'readCurve',
              blockNumber,
            }),
          deadline,
        );
        snapshots.push({ chainId, address, ...params });
      }
    }

    await annotatePoolTransfers(
      events,
      collateralMarkets,
      new Set(routers.concat(lower(deployment.addresses.router))),
      deadline,
    );
    return { events, snapshots, blockTimestamp: blockTimestamp! };
  }

  async function annotatePoolTransfers(
    events: RawEvent[],
    known: Set<Address>,
    routers: Set<Address>,
    deadline?: number,
  ) {
    const swaps = new Set<string>();
    const pendingZeroClaims = new Set<string>();
    const candidates: {
      raw: RawEvent;
      market: Address;
      hasClaimLog: boolean;
    }[] = [];
    for (const raw of events) {
      if (raw.address === collateral) {
        const transfer = decodeCollateral(raw);
        if (!transfer) continue;
        const market = lower(transfer.args.from);
        raw.collateralFromMarket = known.has(market);
        raw.collateralToMarket = known.has(lower(transfer.args.to));
        if (raw.collateralFromMarket && transfer.args.value > 0n) {
          const hasClaimLog = pendingZeroClaims.delete(
            `${raw.txHash}:${market}`,
          );
          candidates.push({ raw, market, hasClaimLog });
        }
        continue;
      }
      if (!known.has(raw.address)) continue;
      const event = decodeMarket(raw);
      const transactionMarket = `${raw.txHash}:${raw.address}`;
      if (
        event?.eventName === 'MintSwapV2' ||
        event?.eventName === 'RedeemSwapV2' ||
        (event?.eventName === 'ClaimPayout' && event.args.payout > 0n)
      ) {
        swaps.add(transactionMarket);
      } else if (event?.eventName === 'ClaimPayout') {
        pendingZeroClaims.add(transactionMarket);
      }
    }
    const calls = new Map<Hash, ReturnType<IndexerRpc['getTransaction']>>();
    const pools = new Map<string, Promise<bigint>>();
    const provenClaims = new Set<string>();
    const fallbackEvidence = new Map<RawEvent, string>();
    for (const batch of batches(candidates, readConcurrency)) {
      await Promise.all(
        batch.map(async ({ raw, market, hasClaimLog }) => {
          if (swaps.has(`${raw.txHash}:${market}`)) return;
          const key = `${market}:${raw.blockNumber}`;
          if (hasClaimLog) {
            raw.marketCall = 'claim';
            provenClaims.add(key);
            return;
          }
          let call = calls.get(raw.txHash);
          if (!call) {
            call = rpcCall(
              '核对无记账日志的市场转出',
              () => rpc.getTransaction({ hash: raw.txHash }),
              deadline,
            );
            calls.set(raw.txHash, call);
          }
          const transaction = await call;
          const target = transaction.to && lower(transaction.to);
          const selector = transaction.input.slice(0, 10);
          if (target === market && selector === skimSelector) {
            raw.marketCall = 'skim';
            return;
          }
          if (
            (target === market && selector === claimSelector) ||
            (target && routers.has(target) && selector === claimAllSelector)
          ) {
            raw.marketCall = 'claim';
            provenClaims.add(key);
            return;
          }

          fallbackEvidence.set(raw, key);
          let pool = pools.get(key);
          if (!pool) {
            pool = rpcCall(
              '核对结算区块奖池',
              () =>
                rpc.readContract({
                  address: market,
                  abi: ftMarketV2Abi,
                  functionName: 'totalMarketCap',
                  blockNumber: raw.blockNumber,
                }),
              deadline,
            );
            pools.set(key, pool);
          }
          raw.marketPoolAfter = await pool;
        }),
      );
    }
    // 区块末归零只证明发生过清池，不能把同块的清扫覆盖成已确认的清池。
    for (const [raw, key] of fallbackEvidence) {
      if (provenClaims.has(key)) raw.marketPoolAfter = null;
    }
  }

  async function advance(
    target: bigint,
    { deadline, canContinue }: AdvanceOptions = {},
  ) {
    let current = (await getCursor())?.blockNumber ?? first - 1n;
    if (target <= current || (deadline !== undefined && Date.now() >= deadline))
      return current;
    try {
      const head = await readHead(deadline);
      const goal = target < head ? target : head;
      let span = BigInt(Math.min(segmentSize, maxSegmentSize));
      while (current < goal) {
        if (canContinue && !(await canContinue())) break;
        const from = current + 1n;
        const upper = current + span;
        const to = upper < goal ? upper : goal;
        let result: Awaited<ReturnType<typeof fetchSegment>>;
        try {
          result = await fetchSegment(from, to, deadline);
        } catch (error) {
          if (from === to || !(error instanceof IndexLogRangeError))
            throw error;
          logServerError('indexer', error.operation, error, { level: 'warn' });
          // 缩短当前段，成功提交后复用该跨度，避免每段重复触发节点限制。
          span = (to - from + 1n) / 2n;
          continue;
        }
        if (canContinue && !(await canContinue())) break;
        if (deadline !== undefined && Date.now() >= deadline) break;

        const applied = await db.transaction(async (tx) => {
          if (!(await tryAdvisoryXactLock(tx, lockName))) return undefined;
          const cursor = await getCursor(tx);
          if ((cursor?.blockNumber ?? first - 1n) !== current)
            return cursor?.blockNumber ?? first - 1n;

          if (result.snapshots.length)
            await tx
              .insert(curveSnapshots)
              .values(result.snapshots)
              .onConflictDoNothing();
          const fresh: RawEvent[] = [];
          for (const batch of batches(result.events, 1000)) {
            const inserted = await tx
              .insert(rawEvents)
              .values(batch)
              .onConflictDoNothing()
              .returning({
                txHash: rawEvents.txHash,
                logIndex: rawEvents.logIndex,
              });
            const keys = new Set(
              inserted.map((event) => `${event.txHash}:${event.logIndex}`),
            );
            fresh.push(
              ...batch.filter((event) =>
                keys.has(`${event.txHash}:${event.logIndex}`),
              ),
            );
          }
          if (fresh.length) {
            const projector = new Projector(tx, deployment);
            await projector.initialize();
            await projector.apply(fresh);
            await invalidatePredatingInvitations(tx, chainId);
          }
          if (deadline !== undefined && Date.now() >= deadline)
            throw new RpcDeadlineExceeded();
          const checkpoint = {
            controller,
            blockNumber: to,
            blockTimestamp: result.blockTimestamp,
            headBlock:
              cursor && cursor.headBlock > head ? cursor.headBlock : head,
            lastSuccessAt: new Date(),
          };
          await tx
            .insert(indexCursor)
            .values({ chainId, ...checkpoint })
            .onConflictDoUpdate({
              target: indexCursor.chainId,
              set: {
                ...checkpoint,
                headBlock: sql`greatest(${indexCursor.headBlock}, excluded.head_block)`,
              },
            });
          return to;
        });
        if (applied === undefined) {
          current = (await getCursor())?.blockNumber ?? first - 1n;
          break;
        }
        current = applied;
      }
      return current;
    } catch (error) {
      if (error instanceof RpcDeadlineExceeded)
        return (await getCursor())?.blockNumber ?? current;
      if (error instanceof IndexerRpcError) await recordRpcFailure(error);
      throw error;
    }
  }

  async function getReceipt(hash: Hash, deadline?: number) {
    try {
      return await rpcCall(
        '读取交易回执',
        () => rpc.getTransactionReceipt({ hash }),
        deadline,
      );
    } catch (error) {
      if (error instanceof TransactionReceiptNotFoundError) return undefined;
      if (error instanceof RpcDeadlineExceeded)
        throw new IndexerRpcError('读取交易回执超时', error);
      throw error;
    }
  }

  async function isKismetReceipt(
    receipt: TransactionReceipt,
    deadline?: number,
  ) {
    if (receipt.status !== 'success' || receipt.blockNumber < first)
      return false;
    await getCursor();
    const routers = await getRouters();
    const contracts = new Set<Address>([...fixed, ...routers]);
    if (
      (receipt.to && contracts.has(lower(receipt.to))) ||
      receipt.logs.some((log) => contracts.has(lower(log.address)))
    ) {
      return true;
    }
    if (receipt.to && lower(receipt.to) === collateral) {
      const approvals = parseEventLogs({
        abi: erc20Abi,
        eventName: 'Approval',
        logs: receipt.logs.filter((log) => lower(log.address) === collateral),
      });
      const allowed = new Set([lower(deployment.addresses.router), ...routers]);
      if (approvals.some(({ args }) =>
        lower(args.owner) === lower(receipt.from) && allowed.has(lower(args.spender)),
      )) return true;
    }
    const candidates = new Set<Address>();
    if (receipt.to) candidates.add(lower(receipt.to));
    for (const log of receipt.logs) {
      if (log.topics[0] && marketTopics.has(log.topics[0]))
        candidates.add(lower(log.address));
      if (
        lower(log.address) === collateral &&
        log.topics[0] === collateralTransferTopic
      ) {
        const transfer = decodeCollateral(log);
        if (transfer) {
          candidates.add(lower(transfer.args.from));
          candidates.add(lower(transfer.args.to));
        }
      }
    }
    // 尚未被游标覆盖的市场，以回执区块对应的 Controller 注册状态验证。
    for (const batch of batches([...candidates], readConcurrency)) {
      const registered = await Promise.all(
        batch.map(async (address) => {
          try {
            return await rpcCall(
              '验证交易涉及的市场',
              async () => {
                try {
                  return await rpc.readContract({
                    address: controller,
                    abi: ftControllerV2Abi,
                    functionName: 'isMarket',
                    args: [address],
                    blockNumber: receipt.blockNumber,
                  });
                } catch (error) {
                  // 部署起点可能早于 Controller 合约出现的区块。
                  if (
                    error instanceof BaseError &&
                    error.walk(
                      (cause) => cause instanceof ContractFunctionZeroDataError,
                    ) instanceof ContractFunctionZeroDataError
                  )
                    return false;
                  throw error;
                }
              },
              deadline,
            );
          } catch (error) {
            if (error instanceof RpcDeadlineExceeded)
              throw new IndexerRpcError('验证交易涉及的市场超时', error);
            throw error;
          }
        }),
      );
      if (registered.some(Boolean)) return true;
    }
    return false;
  }

  async function rebuild() {
    return db.transaction(async (tx) => {
      if (!(await tryAdvisoryXactLock(tx, lockName)))
        throw new Error('索引写事务正在运行，无法重建');
      const cursor = await getCursor(tx);
      if (!cursor) return first - 1n;
      await clearProjections(tx, chainId);
      const projector = new Projector(tx, deployment);
      await projector.initialize();
      let position = first - 1n;
      while (position < cursor.blockNumber) {
        const next = await tx
          .selectDistinct({ blockNumber: rawEvents.blockNumber })
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.chainId, chainId),
              gt(rawEvents.blockNumber, position),
              lte(rawEvents.blockNumber, cursor.blockNumber),
            ),
          )
          .orderBy(asc(rawEvents.blockNumber))
          .limit(rebuildBatchSize);
        if (!next.length) break;
        const upper = next[next.length - 1].blockNumber;
        const events = await tx
          .select()
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.chainId, chainId),
              gt(rawEvents.blockNumber, position),
              lte(rawEvents.blockNumber, upper),
            ),
          )
          .orderBy(
            asc(rawEvents.blockNumber),
            asc(rawEvents.transactionIndex),
            asc(rawEvents.logIndex),
          );
        await projector.apply(events);
        position = upper;
      }
      await invalidatePredatingInvitations(tx, chainId);
      return cursor.blockNumber;
    });
  }

  /** 所有链上读取固定在同一个已提交水位。 */
  async function reconcileCollateral(
    market: Address,
    snapshot?: { blockNumber: bigint; deadline?: number },
  ) {
    const blockNumber =
      snapshot?.blockNumber ?? (await getCursor())?.blockNumber;
    if (blockNumber === undefined) return undefined;
    const address = lower(market);
    const [flow] = await db
      .select({
        total: sql<string>`coalesce(sum(case when ${usdcFlows.kind} = 'external' then ${usdcFlows.amount}
        when ${usdcFlows.kind} = 'skim' then -${usdcFlows.amount} else 0 end), 0)`,
      })
      .from(usdcFlows)
      .where(
        and(
          eq(usdcFlows.chainId, chainId),
          eq(usdcFlows.market, address),
          inArray(usdcFlows.kind, ['external', 'skim']),
          lte(usdcFlows.blockNumber, blockNumber),
        ),
      );
    const [balance, pool] = await Promise.all([
      rpcCall(
        '核对市场 USDC 余额',
        () =>
          rpc.readContract({
            address: collateral,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [address],
            blockNumber,
          }),
        snapshot?.deadline,
      ),
      rpcCall(
        '核对市场奖池',
        () =>
          rpc.readContract({
            address,
            abi: ftMarketV2Abi,
            functionName: 'totalMarketCap',
            blockNumber,
          }),
        snapshot?.deadline,
      ),
    ]);
    const externalNet = BigInt(flow.total);
    return {
      blockNumber,
      balance,
      pool,
      externalNet,
      matches: balance - pool === externalNet,
    };
  }

  async function reconcileOutstandingCollateral({
    deadline,
    report = createAlertSink(db),
  }: { deadline?: number; report?: AlertSink } = {}) {
    const snapshot = await db.transaction(
      async (tx) => {
        const cursor = await getCursor(tx);
        if (!cursor) return undefined;
        return {
          blockNumber: cursor.blockNumber,
          unsettled: (await selectUnsettledMarkets(tx, chainId)).filter(
            ({ collateral: token }) => lower(token) === collateral,
          ),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
    if (!snapshot) return;
    const { blockNumber, unsettled } = snapshot;

    // RPC 在事务之外执行，每个市场的两次链读使用同一游标区块。
    const marketConcurrency = Math.max(1, Math.floor(readConcurrency / 2));
    for (const batch of batches(unsettled, marketConcurrency)) {
      await Promise.all(
        batch.map(async ({ market }) => {
          const details = { market, blockNumber: blockNumber.toString() };
          const result = await reconcileCollateral(market, {
            blockNumber,
            deadline,
          }).catch(async (error: unknown) => {
            if (
              !(error instanceof IndexerRpcError) &&
              !(error instanceof RpcDeadlineExceeded)
            )
              throw error;
            await report({
              level: 'warning',
              type: 'collateral-reconciliation-unknown',
              subject: market,
              details: { ...details, message: '市场 USDC 对账状态未知' },
            });
          });
          if (result?.matches === false) {
            const { balance, pool, externalNet } = result;
            await report({
              level: 'warning',
              type: 'collateral-reconciliation-mismatch',
              subject: market,
              details: {
                ...details,
                balance: balance.toString(),
                totalMarketCap: pool.toString(),
                externalNet: externalNet.toString(),
                difference: (balance - pool - externalNet).toString(),
              },
            });
          }
        }),
      );
    }
  }

  return {
    deployment,
    getCursor,
    getHead,
    checkDelay,
    getReceipt,
    isKismetReceipt,
    advance,
    rebuild,
    reconcileCollateral,
    reconcileOutstandingCollateral,
  };
}

export function createArcIndexer(db: Database) {
  const segment = process.env.INDEX_SEGMENT_SIZE;
  const concurrency = process.env.INDEX_READ_CONCURRENCY;
  const chain = createArcTestnet();
  // 单次 RPC 超时后先尝试备用端点，指数退避统一由索引流程控制。
  const rpc = createPublicClient({
    chain,
    transport: arcRpcTransport(chain),
  });
  return createIndexer({
    db,
    rpc,
    deployment: getDeploymentFromEnv(),
    segmentSize: segment === undefined ? undefined : Number(segment),
    readConcurrency:
      concurrency === undefined ? undefined : Number(concurrency),
  });
}
