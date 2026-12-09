import { receiptEndpoints } from 'kismet-api';
import { getBlitzDeploymentFromEnv } from 'kismet-sdk';
import { BlockNotFoundError, type Address, type Hash } from 'viem';
import { ApiError, apiErrorResponse, contractJson } from '../api/http';
import { MemoryTokenBucket, requestIp } from '../api/memory';
import { createArcServerClient } from '../arc-rpc';
import { createBlitzIndexer } from '../blitz/indexer';
import { retryDbRead, withDb, type Database } from '../db/client';
import { auditLog } from '../db/schema';
import {
  checkWritePolicy,
  limitWrite,
  writeDeploymentEnabled,
  type WritePolicy,
} from '../users/write-policy';
import { createArcIndexer, IndexerRpcError } from './indexer';
import {
  DEFAULT_RECEIPT_BUDGET_MS,
  RECEIPT_VALIDATION_BUDGET_MS,
  getReceiptStatus,
  submitReceipt,
  type BlitzReceiptIndexer,
  type ReceiptContext,
} from './receipts';

type UseReceiptContext = <T>(
  task: (context: ReceiptContext) => Promise<T>,
) => Promise<T>;

export interface ReceiptRouteOptions {
  readonly rateLimit?: (
    request: Request,
    input: { method: 'POST' | 'GET'; txHash: Hash },
  ) => Promise<boolean>;
  readonly budgetMs?: number;
  readonly writePolicy?: WritePolicy;
  readonly readLimiter?: MemoryTokenBucket;
}

function invalidHash() {
  return new ApiError(400, 'invalid_transaction_hash', '交易哈希无效');
}

function rateLimited() {
  return new ApiError(429, 'rate_limited', '请求过于频繁');
}

function receiptErrorResponse(error: unknown, operation: string) {
  return apiErrorResponse(
    error,
    'receipt-api',
    operation,
    error instanceof IndexerRpcError
      ? new ApiError(503, 'rpc_unavailable', '链上查询暂时不可用')
      : undefined,
  );
}

export function createReceiptHandlers(
  useContext: UseReceiptContext,
  {
    rateLimit,
    budgetMs = DEFAULT_RECEIPT_BUDGET_MS,
    writePolicy,
    readLimiter = new MemoryTokenBucket(),
  }: ReceiptRouteOptions = {},
) {
  return {
    async post(request: Request) {
      const startedAt = Date.now();
      try {
        checkWritePolicy(request, writePolicy);
        const input = receiptEndpoints.submit.body.safeParse(
          await request.json().catch(() => undefined),
        );
        if (!input.success) throw invalidHash();
        const { txHash } = input.data;
        if (
          rateLimit &&
          !(await rateLimit(request, { method: 'POST', txHash }))
        )
          throw rateLimited();

        const result = await useContext(async (context) => {
          const { db, indexer } = context;
          const { chainId } = indexer.deployment;
          await limitWrite(
            db,
            chainId,
            'index_receipt',
            { request },
            new Date(startedAt),
            writePolicy,
          );
          return submitReceipt(context, txHash, {
            deadline: startedAt + budgetMs,
            verificationDeadline: startedAt + RECEIPT_VALIDATION_BUDGET_MS,
            onVerified: async (receipt) => {
              // 地址从验证过的链上回执提取，调用方无需提供或控制该地址。
              const actor = receipt.from.toLowerCase() as Address;
              await limitWrite(
                db,
                chainId,
                'index_receipt',
                { address: actor },
                new Date(startedAt),
                writePolicy,
              );
              await db.insert(auditLog).values({
                chainId,
                actor,
                txHash,
                action: 'user.index_receipt',
                params: { receiptBlockNumber: receipt.blockNumber.toString() },
              });
            },
          });
        });
        if (!result)
          throw new ApiError(
            400,
            'invalid_receipt',
            '交易未确认、执行失败或与 Kismet 无关',
          );
        return contractJson(
          receiptEndpoints.submit.response,
          result,
          result.status === 'indexed' ? 200 : 202,
        );
      } catch (error) {
        return receiptErrorResponse(error, 'submit');
      }
    },

    async get(request: Request, hash: string) {
      const deadline = Date.now() + RECEIPT_VALIDATION_BUDGET_MS;
      try {
        if (!readLimiter.take(requestIp(request))) throw rateLimited();
        const input = receiptEndpoints.status.params.safeParse({ hash });
        if (!input.success) throw invalidHash();
        const txHash = input.data.hash;
        if (rateLimit && !(await rateLimit(request, { method: 'GET', txHash })))
          throw rateLimited();
        const result = await retryDbRead(
          () =>
            useContext((context) =>
              getReceiptStatus(context, txHash, deadline),
            ),
          (error) => !(error instanceof IndexerRpcError),
        );
        if (!result)
          throw new ApiError(404, 'receipt_not_found', '没有该交易的入库状态');
        const { blitz, ...status } = result;
        return contractJson(
          receiptEndpoints.status.response,
          status,
          200,
          blitz
            ? undefined
            : {
                'Cache-Control': 'public, s-maxage=5, stale-while-revalidate=5',
              },
        );
      } catch (error) {
        return receiptErrorResponse(error, 'status');
      }
    },
  };
}

function createArcBlitzReceiptIndexer(
  db: Database,
): BlitzReceiptIndexer | undefined {
  const deployment = getBlitzDeploymentFromEnv();
  if (!deployment) return undefined;
  const indexer = createBlitzIndexer({
    db,
    deployment,
    rpc: createArcServerClient(),
  });
  return {
    ...indexer,
    deployment,
    async getBlockHash(blockNumber, deadline) {
      try {
        return (
          (await createArcServerClient({ deadline }).getBlock({ blockNumber }))
            .hash ?? undefined
        );
      } catch (error) {
        if (error instanceof BlockNotFoundError) return undefined;
        throw new IndexerRpcError('校验 Blitz 索引区块', error);
      }
    },
    async getTransactionInput(hash, deadline) {
      try {
        const transaction = await createArcServerClient({
          deadline,
        }).getTransaction({ hash });
        return transaction.input;
      } catch (error) {
        throw new IndexerRpcError('校验 Blitz 授权交易', error);
      }
    },
  };
}

export const arcReceiptHandlers = createReceiptHandlers(
  (task) =>
    withDb((db) =>
      task({
        db,
        indexer: createArcIndexer(db),
        blitz: createArcBlitzReceiptIndexer(db),
      }),
    ),
  { writePolicy: { canWrite: writeDeploymentEnabled } },
);
