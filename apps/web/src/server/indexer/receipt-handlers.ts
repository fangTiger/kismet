import { isHash, type Hash } from 'viem';
import { z } from 'zod';
import { withDb } from '../db/client';
import { createArcIndexer, IndexerRpcError } from './indexer';
import {
  DEFAULT_RECEIPT_BUDGET_MS,
  RECEIPT_VALIDATION_BUDGET_MS,
  getReceiptStatus,
  submitReceipt,
  type ReceiptContext,
} from './receipts';

const hashSchema = z
  .string()
  .refine(isHash)
  .transform((hash) => hash.toLowerCase() as Hash);
const submitSchema = z.object({ txHash: hashSchema });

type UseReceiptContext = <T>(
  task: (context: ReceiptContext) => Promise<T>,
) => Promise<T>;

export interface ReceiptRouteOptions {
  /** 供通用用户接口接入 IP 限流。 */
  readonly rateLimit?: (
    request: Request,
    input: { method: 'POST' | 'GET'; txHash: Hash },
  ) => Promise<boolean>;
  readonly budgetMs?: number;
  readonly canSubmit?: () => boolean;
}

function json(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
}

function invalidHash() {
  return json(
    { error: 'invalid_transaction_hash', message: '交易哈希无效' },
    400,
  );
}

function rateLimited() {
  return json({ error: 'rate_limited', message: '请求过于频繁' }, 429);
}

function rpcUnavailable() {
  return json({ error: 'rpc_unavailable', message: '链上查询暂时不可用' }, 503);
}

export function createReceiptHandlers(
  useContext: UseReceiptContext,
  {
    rateLimit,
    budgetMs = DEFAULT_RECEIPT_BUDGET_MS,
    canSubmit,
  }: ReceiptRouteOptions = {},
) {
  return {
    async post(request: Request) {
      const startedAt = Date.now();
      if (canSubmit && !canSubmit()) {
        return json(
          { error: 'read_only_deployment', message: '当前部署只开放查询' },
          403,
        );
      }
      const input = submitSchema.safeParse(
        await request.json().catch(() => undefined),
      );
      if (!input.success) return invalidHash();
      const { txHash } = input.data;
      if (rateLimit && !(await rateLimit(request, { method: 'POST', txHash })))
        return rateLimited();

      try {
        const result = await useContext((context) =>
          submitReceipt(context, txHash, {
            deadline: startedAt + budgetMs,
            verificationDeadline: startedAt + RECEIPT_VALIDATION_BUDGET_MS,
          }),
        );
        if (!result) {
          return json(
            {
              error: 'invalid_receipt',
              message: '交易未确认、执行失败或与 Kismet 无关',
            },
            400,
          );
        }
        return json(result, result.status === 'indexed' ? 200 : 202);
      } catch (error) {
        if (error instanceof IndexerRpcError) return rpcUnavailable();
        throw error;
      }
    },

    async get(request: Request, hash: string) {
      const deadline = Date.now() + RECEIPT_VALIDATION_BUDGET_MS;
      const input = hashSchema.safeParse(hash);
      if (!input.success) return invalidHash();
      const txHash = input.data;
      if (rateLimit && !(await rateLimit(request, { method: 'GET', txHash })))
        return rateLimited();

      try {
        const result = await useContext((context) =>
          getReceiptStatus(context, txHash, deadline),
        );
        return result
          ? json(result)
          : json(
              { error: 'receipt_not_found', message: '没有该交易的入库状态' },
              404,
            );
      } catch (error) {
        if (error instanceof IndexerRpcError) return rpcUnavailable();
        throw error;
      }
    },
  };
}

export const arcReceiptHandlers = createReceiptHandlers(
  (task) => withDb((db) => task({ db, indexer: createArcIndexer(db) })),
  {
    canSubmit: () =>
      process.env.VERCEL_ENV !== 'preview' ||
      process.env.VERCEL_GIT_COMMIT_REF === 'staging',
  },
);
